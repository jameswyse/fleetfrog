use super::*;
use crate::menu_bar::{self, HubState};
use std::io::Read;
use tokio::io::AsyncWriteExt;
use tokio::sync::oneshot;

const RESTORED: &str = "FleetFrog started the previous agent again. For a hub on your network, allow FleetFrog in System Settings › Privacy & Security › Local Network, then try again.";
const NOT_RESTORED: &str =
    "Couldn't restart the previous agent. Restart this Mac and open FleetFrog again.";

async fn bootstrap(path: &str) -> bool {
    launchctl(&["bootstrap", &service::launchd_domain(), path])
        .await
        .is_ok_and(|out| out.status.success())
}

async fn restore(job: &Job) -> Result<(), String> {
    stop(running().await?).await?;
    if !job.program.is_file() {
        return Err(OTHER_COPY.into());
    }
    if !bootstrap(&job.path).await {
        return Err(NOT_RESTORED.into());
    }
    Err(RESTORED.into())
}

async fn try_switch(
    job: &Job,
    connected: oneshot::Receiver<bool>,
    wait: Duration,
) -> Result<(), String> {
    let definition = job.app_definition()?;
    let previous = fs::read(&job.path).map_err(|_| RETRY)?;
    let trial = paths::join(
        &config::config_directory(),
        &format!("switch-{}.plist", crate::random_suffix()),
    );
    files::replace_private(&trial, definition.as_bytes()).map_err(|_| RETRY)?;
    let switched = async {
        let previous_pid = running().await?;
        if stop(previous_pid).await.is_ok()
            && bootstrap(&trial).await
            && matches!(tokio::time::timeout(wait, connected).await, Ok(Ok(true)))
            && fs::read(&job.path).is_ok_and(|current| current == previous)
            && files::replace_private(&job.path, definition.as_bytes()).is_ok()
        {
            return Ok(());
        }
        if previous_pid.is_some_and(alive) {
            return Err(STOP_FAILED.into());
        }
        restore(job).await
    }
    .await;
    let _ = fs::remove_file(trial);
    switched
}

pub async fn switch_agent() -> Result<(), String> {
    let _update = update::settings_lock(true).map_err(|_| UPDATING)?;
    let job = Job::read()?.ok_or(OTHER_COPY)?;
    let program = service::agent_executable()?;
    if installed_app::around(&program).is_none()
        || installed_app::around(&job.program).is_some()
        || !job.program.is_file()
        || config::load_agent_config().ok().flatten().is_none()
    {
        return Err(OTHER_COPY.into());
    }
    let (notify, confirmed) = oneshot::channel();
    std::thread::spawn(move || {
        let mut byte = [0];
        let _ = notify.send(std::io::stdin().read_exact(&mut byte).is_ok() && byte == [1]);
    });
    try_switch(&job, confirmed, Duration::from_secs(120)).await?;
    if let Err(error) = link(&program) {
        crate::log::warning("Couldn't link the FleetFrog command", error);
    }
    if old_menu().is_some()
        && let Err(error) = menu_bar::uninstall().await
    {
        crate::log::warning("Couldn't remove the old menu", error);
    }
    Ok(())
}

pub(crate) async fn switch() -> Result<(), String> {
    if !legacy() {
        return Err(OTHER_COPY.into());
    }
    super::super::LATEST.lock().unwrap().snapshot = None;
    let mut child = AsyncCommand::new(service::agent_executable()?)
        .arg("switch-agent")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| RETRY)?;
    let mut input = child.stdin.take().unwrap();
    let wait = child.wait_with_output();
    tokio::pin!(wait);
    let connected = async {
        while !super::super::LATEST
            .lock()
            .unwrap()
            .snapshot
            .as_ref()
            .is_some_and(|s| matches!(s.hub, HubState::Connected))
        {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let _ = input.write_all(&[1]).await;
    };
    let output = tokio::select! {
        result = &mut wait => result,
        () = connected => wait.await,
    }
    .map_err(|_| RETRY)?;
    if output.status.code().is_none() {
        let _update = update::settings_lock(true).map_err(|_| UPDATING)?;
        if let Some(job) = legacy_job() {
            return restore(&job).await;
        }
    }
    if output.status.success()
        || (output.status.code().is_none() && Job::read()?.is_some_and(|job| job.current()))
    {
        let mut latest = super::super::LATEST.lock().unwrap();
        latest.switching = false;
        if let Some(snapshot) = latest.snapshot.clone() {
            menu_bar::show_after_switch(snapshot);
        }
        return Ok(());
    }
    let problem = String::from_utf8_lossy(&output.stdout);
    Err(if problem.trim().is_empty() {
        RETRY
    } else {
        problem.trim()
    }
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn switch_commits_only_after_connection_and_restores_a_manual_job_on_failure() {
        if !crate::app_settings::tests::isolated("app_settings::installation::switch::tests::switch_commits_only_after_connection_and_restores_a_manual_job_on_failure".into()) {
            return;
        }
        let home = PathBuf::from(paths::home());
        let script = home.join("launchctl");
        fs::write(
            &script,
            r#"#!/bin/sh
case "$1" in
    print)
        if test -f "$HOME/print-error" && test ! -e "$HOME/loaded"; then
            mv "$HOME/print-error" "$HOME/failed"
            exit 1
        fi
        test -e "$HOME/loaded" || exit 113
        if test -f "$HOME/print-error"; then echo "pid = $(cat "$HOME/print-error")"; fi ;;
    bootout) mv "$HOME/loaded" "$HOME/previous" ;;
    bootstrap)
        test ! -e "$HOME/loaded" || exit 1
        if test -e "$HOME/failed" && kill -0 "$(cat "$HOME/failed")" 2>/dev/null; then exit 1; fi
        case "$3" in
            *switch-*) test ! -e "$HOME/fail" || exit 1 ;;
        esac
        cp "$3" "$HOME/loaded" ;;
esac
"#,
        )
        .unwrap();
        fs::set_permissions(script, fs::Permissions::from_mode(0o700)).unwrap();
        let path = "/usr/bin:/bin:/custom & tools";
        assert!(service::register_app(path.into()).is_ok());
        service::set_start_at_login(false).unwrap();
        let file = service::launch_agent().unwrap().path;
        let cli = home.join("fleetfrog");
        fs::write(&cli, "previous").unwrap();
        let old = fs::read_to_string(&file).unwrap().replace(
            &service::agent_executable()
                .unwrap()
                .to_string_lossy()
                .to_string(),
            cli.to_str().unwrap(),
        );
        fs::write(&file, &old).unwrap();
        let loaded = home.join("loaded");
        fs::write(&loaded, &old).unwrap();
        let job = Job::read().unwrap().unwrap();
        assert!(legacy());
        for failure in ["timeout", "closed", "print-error", "bootstrap"] {
            let (sender, receiver) = oneshot::channel();
            match failure {
                "closed" => drop(sender),
                "print-error" => {
                    let mut slow = AsyncCommand::new("/bin/sleep").arg("0.6").spawn().unwrap();
                    fs::write(home.join("print-error"), slow.id().unwrap().to_string()).unwrap();
                    tokio::spawn(async move { slow.wait().await.unwrap() });
                }
                "bootstrap" => fs::write(home.join("fail"), "").unwrap(),
                _ => {}
            }
            assert_eq!(
                try_switch(&job, receiver, Duration::from_millis(5))
                    .await
                    .unwrap_err(),
                RESTORED
            );
            assert_eq!(fs::read_to_string(&loaded).unwrap(), old);
            assert_eq!(fs::read_to_string(&file).unwrap(), old);
        }
        fs::rename(home.join("fail"), home.join("retry")).unwrap();
        let moved = home.join("moved");
        fs::rename(&cli, &moved).unwrap();
        assert!(!legacy());
        assert_eq!(restore(&job).await.unwrap_err(), OTHER_COPY);
        assert!(!loaded.exists());
        assert_eq!(fs::read_to_string(&file).unwrap(), old);
        fs::rename(moved, cli).unwrap();
        let (sender, receiver) = oneshot::channel();
        sender.send(true).unwrap();
        try_switch(&job, receiver, Duration::from_secs(1))
            .await
            .unwrap();
        assert_eq!(fs::read(&loaded).unwrap(), fs::read(&file).unwrap());
        let new = Job::read().unwrap().unwrap();
        assert!(new.current());
        assert_eq!(new.search_path.as_deref(), Some(path));
        assert!(!service::launch_agent().unwrap().start_at_login);
    }
}
