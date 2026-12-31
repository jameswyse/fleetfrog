#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::fs;
use std::os::unix::process::CommandExt;
use std::process::Stdio;
use support::World;

#[tokio::test]
async fn a_closed_reader_does_not_fail_a_successful_update_check() {
    let world = World::new().await;
    world.state().target_version = Some(env!("FLEETFROG_AGENT_VERSION"));
    let (reader, writer) = std::io::pipe().unwrap();
    drop(reader);
    let status = world
        .command(&["check-update"])
        .stdout(writer)
        .status()
        .await
        .unwrap();
    assert_eq!(world.state().requests, ["TargetVersion"]);
    assert!(status.success());
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn service_commands_keep_the_start_at_login_choice() {
    let world = World::new().await;
    world.program("launchctl", "#!/bin/sh\necho \"$@\" >> \"$HOME/calls\"\n");
    let login = world.path("Library/LaunchAgents/net.fleetfrog.agent-dev.plist");
    let manual = world.path(".config/fleetfrog-dev/net.fleetfrog.agent-dev.plist");
    let (executable, _) = staged(&world, false);
    let command = async |args: &[&str]| {
        let mut command = world.command_at(&executable, args);
        if args == ["service", "install"] {
            command
                .env_remove("FLEETFROG_CONFIG_DIR")
                .env("XDG_CONFIG_HOME", world.path("other"));
        }
        let output = command.stdout(Stdio::piped()).output().await.unwrap();
        assert!(output.status.success(), "{args:?}");
        serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap()
    };

    assert_eq!(
        command(&["agent", "install"]).await["definition"],
        login.to_str().unwrap()
    );
    for path in [&login, &manual] {
        if path == &manual {
            fs::create_dir_all(manual.parent().unwrap()).unwrap();
            fs::rename(&login, &manual).unwrap();
        }
        assert_eq!(
            command(&["agent", "status"]).await["agent"]["serviceInstalled"],
            true
        );
        assert_eq!(
            command(&["service", "install"]).await["definition"],
            path.to_str().unwrap()
        );
        if cfg!(fleetfrog_release) {
            assert_eq!(command(&["update", "--yes"]).await["restarted"], true);
        }
        let calls = fs::read_to_string(world.path("calls")).unwrap();
        let last = calls.lines().last().unwrap();
        assert!(last.starts_with("bootstrap ") && last.ends_with(path.to_str().unwrap()));
        assert_ne!(login.exists(), manual.exists());
    }
    command(&["agent", "uninstall"]).await;
    assert_eq!(
        command(&["agent", "status"]).await["agent"]["serviceInstalled"],
        false
    );
    assert!(!login.exists() && !manual.exists());

    fs::write(&manual, "old manual service").unwrap();
    world.write(
        "Library/LaunchAgents/net.fleetfrog.agent-dev.plist",
        "reinstalled",
        0,
    );
    assert_eq!(
        command(&["agent", "install"]).await["definition"],
        login.to_str().unwrap()
    );
    assert!(!manual.exists());
}

#[tokio::test]
async fn released_updaters_check_the_saved_pairing_before_replacing_the_agent() {
    let world = World::new().await;
    world.write("config/agent.json", "broken pairing", 0);
    let mut command = world.command(&["--version"]);
    assert!(command.status().await.unwrap().success());

    command
        .as_std_mut()
        .arg0("/bin/.fleetfrog.download.1234567890abcdef");
    assert!(!command.status().await.unwrap().success());
    command.env("FLEETFROG_CONFIG_DIR", world.path("missing"));
    assert!(!command.status().await.unwrap().success());
}

#[tokio::test]
async fn the_download_checks_the_hub_without_taking_over_or_writing_policy_defaults() {
    let world = World::new().await;
    let policy = r#"{"allowedTiers":["git"]}"#;
    world.write("config/policy.json", policy, 0);
    world.state().target_version = Some(env!("FLEETFROG_AGENT_VERSION"));
    let mut check = world.command(&["check-update"]);
    let output = check.stdout(Stdio::piped()).output().await.unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim(),
        env!("FLEETFROG_AGENT_VERSION")
    );
    assert_eq!(world.state().requests, ["TargetVersion"]);
    assert_eq!(
        fs::read_to_string(world.path("config/policy.json")).unwrap(),
        policy
    );

    world.write("config/policy.json", "broken policy", 0);
    assert!(!check.status().await.unwrap().success());
    assert_eq!(world.state().requests, ["TargetVersion"]);
}

#[tokio::test]
async fn the_download_needs_a_matching_version_from_the_hub() {
    let world = World::new().await;
    let mut check = world.command(&["check-update"]);
    assert!(!check.status().await.unwrap().success());
    world.state().target_version = Some("99.0.0");
    assert!(!check.status().await.unwrap().success());
    assert_eq!(world.state().requests, ["TargetVersion", "TargetVersion"]);
}

#[tokio::test]
async fn only_an_install_can_start_without_a_pairing() {
    let world = World::new().await;
    let mut install = world.command(&["--version"]);
    install.as_std_mut().arg0("/bin/.fleetfrog.download.abc123");
    install.env("FLEETFROG_CONFIG_DIR", world.path("empty"));
    assert!(install.status().await.unwrap().success());
    assert!(
        !world
            .command(&["check-update"])
            .env("FLEETFROG_CONFIG_DIR", world.path("empty"))
            .status()
            .await
            .unwrap()
            .success()
    );
    assert!(!world.path("empty").exists());

    world.write("config/agent.json", "obsolete pairing", 0);
    let mut pair = world.command(&["--version", "--pair"]);
    pair.as_std_mut().arg0("/bin/.fleetfrog.download.abc123");
    assert!(pair.status().await.unwrap().success());
    world.write("config/policy.json", "broken policy", 0);
    assert!(!pair.status().await.unwrap().success());
}

fn staged(world: &World, started: bool) -> (std::path::PathBuf, std::path::PathBuf) {
    use aws_lc_rs::digest::{SHA256, digest};
    use std::os::unix::fs::MetadataExt;
    let executable = world.path("bin/fleetfrog");
    let download = world.path("bin/.fleetfrog.download.1234567890abcdef");
    world.program(
        ".fleetfrog.download.1234567890abcdef",
        "#!/bin/sh\nkill -KILL $$\n",
    );
    let copied = std::process::Command::new("cp")
        .arg(env!("CARGO_BIN_EXE_fleetfrog"))
        .arg(&executable)
        .status()
        .unwrap();
    assert!(copied.success());
    let checksum: String = digest(&SHA256, &fs::read(&download).unwrap())
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    world.write(
        "config/agent-update.json",
        serde_json::json!({
            "executable": executable,
            "inode": executable.metadata().unwrap().ino(),
            "previous": env!("FLEETFROG_AGENT_VERSION"),
            "version": "99.0.0",
            "suffix": "1234567890abcdef",
            "checksum": checksum,
            "started": started,
        })
        .to_string(),
        0,
    );
    world.state().target_version = Some("99.0.0");
    (executable, download)
}

#[tokio::test]
async fn a_crashing_replacement_runs_once_and_the_service_reports_the_rollback() {
    use std::os::unix::process::ExitStatusExt;
    let world = World::new().await;
    let (executable, download) = staged(&world, false);
    let mut service = world.command_at(&executable, &["agent", "run"]);
    let status = tokio::time::timeout(std::time::Duration::from_secs(10), service.status())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(status.signal(), Some(libc::SIGKILL));

    let mut restarted = service.spawn().unwrap();
    world
        .until("the previous agent reports why it came back", |state| {
            !state.update_failures.is_empty() && !state.usage_reports.is_empty()
        })
        .await;
    assert!(!download.exists());
    let failure = world.state().update_failures[0].clone();
    assert_eq!(failure["version"], "99.0.0");
    assert_eq!(failure["rolledBack"], true);
    assert!(failure["message"].as_str().unwrap().contains("two minutes"));
    restarted.kill().await.unwrap();
}

#[tokio::test]
async fn a_power_cut_after_recording_the_attempt_never_starts_the_replacement_again() {
    let world = World::new().await;
    let (executable, download) = staged(&world, true);
    let mut service = world.command_at(&executable, &["agent", "run"]);
    let mut restarted = service.spawn().unwrap();
    world
        .until("the working agent reconnects", |state| {
            !state.usage_reports.is_empty()
        })
        .await;
    assert!(!download.exists());
    restarted.kill().await.unwrap();
}

#[tokio::test]
async fn a_reboot_before_the_first_attempt_keeps_the_working_agent() {
    let world = World::new().await;
    let (executable, download) = staged(&world, false);
    fs::File::open(world.path("config/agent-update.json"))
        .unwrap()
        .set_modified(std::time::SystemTime::UNIX_EPOCH)
        .unwrap();
    let mut service = world.command_at(&executable, &["agent", "run"]);
    let mut restarted = service.spawn().unwrap();
    world
        .until("the working agent reports the interrupted swap", |state| {
            !state.update_failures.is_empty() && !state.usage_reports.is_empty()
        })
        .await;
    assert!(!download.exists());
    restarted.kill().await.unwrap();
}
