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
