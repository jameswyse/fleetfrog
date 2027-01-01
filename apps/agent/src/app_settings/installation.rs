use std::fs::{self, File};
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::Value;
use tokio::process::Command as AsyncCommand;

use crate::{config, files, installed_app, instance, paths, policy, service, update};

mod switch;
pub(super) use switch::switch;
pub use switch::switch_agent;

const RETRY: &str = "Couldn't switch to this app. Check your LaunchAgents folder and try again.";
const STOP_FAILED: &str = "Couldn't stop FleetFrog. Restart this Mac and try again.";
const OTHER_COPY: &str = "The installed copy changed. Reopen FleetFrog.";
const UPDATING: &str = "Wait for FleetFrog to finish updating and try again.";

pub(super) fn editable() -> Result<File, String> {
    update::settings_lock(false).map_err(|error| match error.kind() {
        std::io::ErrorKind::WouldBlock => UPDATING.into(),
        _ => "Check that FleetFrog can read and write its settings folder.".into(),
    })
}

pub(super) fn updating() -> bool {
    update::settings_lock(false).is_err_and(|e| e.kind() == std::io::ErrorKind::WouldBlock)
}

fn plist(path: &Path) -> Option<Value> {
    let output = Command::new("/usr/bin/plutil")
        .args(["-convert", "json", "-o", "-", "--"])
        .arg(path)
        .output()
        .ok()?;
    serde_json::from_slice(&output.stdout).ok()
}

struct Job {
    path: String,
    program: PathBuf,
    search_path: Option<String>,
}

impl Job {
    fn read() -> Result<Option<Self>, String> {
        let Some(job) = service::launch_agent() else {
            return Ok(None);
        };
        let data = plist(Path::new(&job.path)).ok_or(OTHER_COPY)?;
        let args = data["ProgramArguments"].as_array().ok_or(OTHER_COPY)?;
        let program = PathBuf::from(args.first().and_then(Value::as_str).ok_or(OTHER_COPY)?);
        if !program.is_absolute()
            || data["Label"] != service::launchd_label()
            || data.get("Program").is_some_and(|p| p != &args[0])
            || !(args[1..] == ["agent", "run"] || args[1..] == ["run"])
        {
            return Err(OTHER_COPY.into());
        }
        let environment = &data["EnvironmentVariables"];
        if environment.get(instance::VARIABLE).and_then(Value::as_str)
            != instance::current().as_deref()
            || environment["FLEETFROG_CONFIG_DIR"]
                .as_str()
                .is_some_and(|path| path != config::config_directory())
        {
            return Err(OTHER_COPY.into());
        }
        Ok(Some(Self {
            path: job.path,
            program,
            search_path: environment["PATH"].as_str().map(String::from),
        }))
    }

    fn app_definition(&self) -> Result<String, String> {
        let path = self
            .search_path
            .clone()
            .unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
        service::app_definition(path).map_err(|_| RETRY.into())
    }

    fn current(&self) -> bool {
        service::agent_executable().is_ok_and(|program| program == self.program)
    }
}

pub(crate) fn guard_uninstall() -> Result<Option<File>, String> {
    if Job::read()
        .ok()
        .flatten()
        .is_some_and(|job| installed_app::around(&job.program).is_some())
    {
        return editable().map(Some);
    }
    Ok(None)
}

fn legacy_job() -> Option<Job> {
    Job::read()
        .ok()
        .flatten()
        .filter(|job| installed_app::around(&job.program).is_none() && !job.current())
}

pub(super) fn legacy() -> bool {
    legacy_job().is_some_and(|job| job.program.is_file())
}

pub(super) fn missing_cli() -> bool {
    legacy_job().is_some_and(|job| matches!(job.program.try_exists(), Ok(false)))
}

pub(super) async fn stop_missing_cli() -> Result<(), String> {
    let _update = editable()?;
    let _lock = policy::try_lock_policy().ok_or("FleetFrog is changing settings. Try again.")?;
    if !matches!(config::load_agent_config(), Ok(None)) || !missing_cli() {
        return Err(OTHER_COPY.into());
    }
    stop(running().await?).await?;
    super::LATEST.lock().unwrap().snapshot = None;
    Ok(())
}

pub(super) async fn replace_missing_cli() -> Result<(), String> {
    let job = legacy_job()
        .filter(|job| matches!(job.program.try_exists(), Ok(false)))
        .ok_or(OTHER_COPY)?;
    let previous = fs::read(&job.path).map_err(|_| OTHER_COPY)?;
    let definition = job.app_definition()?;
    stop(running().await?).await?;
    if !matches!(job.program.try_exists(), Ok(false))
        || fs::read(&job.path).map_err(|_| OTHER_COPY)? != previous
    {
        return Err(OTHER_COPY.into());
    }
    files::replace_private(&job.path, definition.as_bytes()).map_err(|_| RETRY)?;
    super::LATEST
        .lock()
        .unwrap()
        .snapshot
        .take_if(|s| !matches!(s.hub, crate::menu_bar::HubState::NotRunning));
    Ok(())
}

fn old_menu() -> Option<Value> {
    let app = PathBuf::from(config::config_directory()).join("FleetFrog.app");
    if app.is_symlink() {
        return None;
    }
    let info = plist(&app.join("Contents/Info.plist"))?;
    (info["CFBundleIdentifier"] == instance::named("net.fleetfrog.menu-bar")
        && info["CFBundleExecutable"] == "FleetFrog")
        .then_some(info)
}

pub(super) fn previous_version() -> Option<String> {
    old_menu()?["CFBundleShortVersionString"]
        .as_str()
        .map(String::from)
}

fn cli() -> PathBuf {
    PathBuf::from(paths::home())
        .join(".local/bin")
        .join(instance::named("fleetfrog"))
}

pub fn remove_link(program: &Path) -> std::io::Result<()> {
    let path = cli();
    match fs::read_link(&path) {
        Ok(target) if target == program => fs::remove_file(path),
        Err(error)
            if !matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidInput
            ) =>
        {
            Err(error)
        }
        _ => Ok(()),
    }
}

fn is_cli(path: &Path) -> bool {
    if !path.is_file() || path.is_symlink() {
        return false;
    }
    let Ok(bytes) = fs::read(path) else {
        return false;
    };
    bytes.starts_with(&[0xcf, 0xfa, 0xed, 0xfe])
        && bytes.split(|b| *b == 0).any(|part| {
            part.windows(b"fleetfrog agent install".len())
                .any(|s| s == b"fleetfrog agent install")
        })
}

fn link(program: &Path) -> std::io::Result<()> {
    let path = cli();
    let parent = path.parent().unwrap();
    fs::create_dir_all(parent)?;
    if path.is_symlink() {
        return Ok(());
    }
    if !path.try_exists()? {
        return symlink(program, path);
    }
    if !is_cli(&path) {
        return Ok(());
    }
    let staged = parent.join(format!(".fleetfrog-{}", crate::random_suffix()));
    symlink(program, &staged)?;
    if let Err(error) = fs::rename(&staged, path) {
        let _ = fs::remove_file(staged);
        return Err(error);
    }
    Ok(())
}

pub(super) fn link_after_connection() {
    if let Ok(Some(job)) = Job::read()
        && job.current()
        && installed_app::around(&job.program).is_some()
        && let Err(error) = link(&job.program)
    {
        crate::log::warning("Couldn't link the FleetFrog command", error);
    }
}

pub(super) async fn login_path() -> String {
    let fallback = std::env::var("PATH").unwrap_or_default();
    let shell = paths::env("SHELL").unwrap_or_else(|| "/bin/zsh".into());
    let login = AsyncCommand::new(shell)
        .args(["-lc", r#"printf '\0%s\0' "$PATH""#])
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .output();
    if let Ok(Ok(output)) = tokio::time::timeout(Duration::from_secs(5), login).await
        && output.status.success()
        && let Some(path) = output.stdout.split(|b| *b == 0).nth(1)
        && let Ok(path) = std::str::from_utf8(path)
        && !path.is_empty()
    {
        return crate::installed_programs::app_path(
            Some(std::ffi::OsStr::new(path)),
            Path::new(&paths::home()),
        )
        .to_string_lossy()
        .into_owned();
    }
    fallback
}

async fn launchctl(args: &[&str]) -> Result<std::process::Output, String> {
    tokio::time::timeout(
        Duration::from_secs(10),
        AsyncCommand::new("launchctl")
            .args(args)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| STOP_FAILED)?
    .map_err(|_| STOP_FAILED.into())
}

fn service_target() -> String {
    format!("{}/{}", service::launchd_domain(), service::launchd_label())
}

async fn running() -> Result<Option<u32>, String> {
    let result = launchctl(&["print", &service_target()]).await?;
    match result.status.code() {
        Some(0) => Ok(Some(
            String::from_utf8_lossy(&result.stdout)
                .lines()
                .find_map(|line| line.trim().strip_prefix("pid = ")?.parse().ok())
                .unwrap_or(0),
        )),
        Some(113 | 3) => Ok(None),
        _ => Err(STOP_FAILED.into()),
    }
}

fn alive(pid: u32) -> bool {
    pid != 0 && unsafe { libc::kill(pid as i32, 0) } == 0
}

async fn stop(previous: Option<u32>) -> Result<(), String> {
    let Some(pid) = previous else {
        return Ok(());
    };
    let result = launchctl(&["bootout", &service_target()]).await;
    for _ in 0..300 {
        if !alive(pid) {
            if running().await?.is_none() {
                return Ok(());
            }
            if !result.as_ref().is_ok_and(|output| output.status.success()) {
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err(STOP_FAILED.into())
}

pub(super) async fn stop_current() -> Result<(), String> {
    if Job::read()?.is_some_and(|job| !job.current()) {
        return Err(OTHER_COPY.into());
    }
    stop(running().await?).await?;
    super::LATEST.lock().unwrap().snapshot = None;
    Ok(())
}

pub(super) async fn quit(cancel_transfer: bool) -> Result<bool, String> {
    let running = running().await?;
    if running.is_none() {
        return Ok(true);
    }
    if !Job::read()?.is_some_and(|job| job.current()) {
        return Err(OTHER_COPY.into());
    }
    let _idle = if cancel_transfer {
        None
    } else {
        let Some(idle) = crate::transfer::try_lock()? else {
            return Ok(false);
        };
        Some(idle)
    };
    stop(running).await?;
    Ok(true)
}

pub(super) async fn remove() -> Result<(), String> {
    let _update = editable()?;
    let _lock = policy::try_lock_policy().ok_or("FleetFrog is changing settings. Try again.")?;
    let program = service::agent_executable()?;
    if installed_app::around(&program).is_none() {
        return Err(OTHER_COPY.into());
    }
    let job = Job::read()?;
    stop_current().await?;
    if let Some(job) = job {
        fs::remove_file(job.path).map_err(|_| {
            "Couldn't remove the background service. Check your LaunchAgents folder and try again."
        })?;
    }
    remove_link(&program)
        .map_err(|_| "Couldn't remove the command line link. Check ~/.local/bin and try again.")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn uses_the_login_path_and_only_replaces_and_removes_its_own_command() {
        if !crate::app_settings::tests::isolated("app_settings::installation::tests::uses_the_login_path_and_only_replaces_and_removes_its_own_command".into()) {
            return;
        }
        assert_eq!(login_path().await, std::env::var("PATH").unwrap());
        let shell = PathBuf::from(paths::home()).join("shell");
        fs::write(
            &shell,
            "#!/bin/sh\nprintf 'welcome\\0/custom/bin:/bin\\0'\n",
        )
        .unwrap();
        fs::set_permissions(&shell, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(login_path().await.starts_with("/custom/bin:/bin:"));
        let program = Path::new("/Applications/FleetFrog.app/Contents/MacOS/FleetFrog");
        let other = Path::new("/other/fleetfrog");
        fs::create_dir_all(cli().parent().unwrap()).unwrap();
        symlink(other, cli()).unwrap();
        link(program).unwrap();
        remove_link(program).unwrap();
        assert_eq!(fs::read_link(cli()).unwrap(), other);
        fs::rename(cli(), shell).unwrap();
        fs::write(cli(), "unrelated").unwrap();
        link(program).unwrap();
        assert_eq!(fs::read_to_string(cli()).unwrap(), "unrelated");
        let wrapper = "#!/bin/sh\nexec /opt/bin/fleetfrog agent install";
        fs::write(cli(), wrapper).unwrap();
        link(program).unwrap();
        assert_eq!(fs::read_to_string(cli()).unwrap(), wrapper);
        fs::write(cli(), b"\xcf\xfa\xed\xfefleetfrog agent install").unwrap();
        link(program).unwrap();
        assert_eq!(fs::read_link(cli()).unwrap(), program);
        let folder = cli().parent().unwrap().to_owned();
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o500)).unwrap();
        let denied = remove_link(program);
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(denied.is_err());
        assert!(cli().is_symlink());
        remove_link(program).unwrap();
        assert!(!cli().is_symlink());
    }
}
