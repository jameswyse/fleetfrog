use std::process::{Command, Output};

fn command(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_fleetfrog"))
        .env_clear()
        .env("FLEETFROG_INSTANCE", "test-commands")
        .env("FLEETFROG_CONFIG_DIR", "target/test-commands-unpaired")
        .env("HOME", "target/test-commands-unpaired")
        .args(args)
        .output()
        .unwrap()
}

#[test]
fn help_wins_before_starting_an_agent_contacting_the_hub_or_changing_files() {
    for args in [
        &["run", "--help"][..],
        &["agent", "run", "--help"],
        &["agent", "install", "--help"],
        &["agent", "pair", "--help", "unused"],
        &["projects", "create", "unused", "--help"],
        &["--help", "logout"],
        &["login", "--help"],
        &["update", "--help"],
        &["mcp", "--help"],
    ] {
        let output = command(args);
        assert!(output.status.success(), "{args:?}");
        assert!(!output.stdout.is_empty());
        assert!(output.stderr.is_empty());
        assert!(!output.stdout.contains(&27));
    }
    assert!(!std::path::Path::new("target/test-commands-unpaired").exists());
}

#[test]
fn removed_commands_and_extra_arguments_fail_before_doing_anything() {
    for args in [
        &["pair", "unused"][..],
        &["history-session"],
        &["list"],
        &["library-search"],
        &["agent", "run", "--unknown"],
        &["run", "--bad"],
        &["agent", "status", "extra"],
        &["service", "uninstall"],
        &["agent", "allow", "sessions", "--unknown"],
        &["agent", "install", "extra"],
        &["status", "--unknown"],
        &["update", "--bad"],
        &["check-update", "extra"],
        &["--version", "extra"],
        &["login", "--token", "unused"],
        &["logout", "unused"],
        &["mcp", "unused"],
        &["projects", "list", "--unknown"],
    ] {
        let output = command(args);
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        assert!(output.stdout.is_empty());
        assert!(!String::from_utf8_lossy(&output.stderr).contains("unused"));
    }
}

#[test]
fn remote_http_sign_in_requires_the_same_opt_in_as_pairing() {
    let result = command(&["login", "http://hub.example.invalid", "--no-browser"]);
    assert!(!result.status.success());
    assert!(
        String::from_utf8(result.stderr)
            .unwrap()
            .contains("--insecure")
    );
}
