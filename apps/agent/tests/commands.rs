use std::process::{Command, Output};

fn program(args: &[&str]) -> Command {
    let mut program = Command::new(env!("CARGO_BIN_EXE_fleetfrog"));
    program
        .env_clear()
        .env("FLEETFROG_INSTANCE", "test-commands")
        .env("FLEETFROG_CONFIG_DIR", "target/test-commands-unpaired")
        .env("HOME", "target/test-commands-unpaired")
        .args(args);
    program
}

fn command(args: &[&str]) -> Output {
    program(args).output().unwrap()
}

#[test]
fn help_and_client_output_end_quietly_when_the_reader_closes_the_pipe() {
    for args in [
        &["--help"][..],
        &["projects", "create", "-h"],
        &["status"],
        &["--version"],
    ] {
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        let output = program(args).stdout(writer).output().unwrap();
        assert!(
            output.stderr.is_empty(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.status.success(), "{args:?}");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_full_output_device_is_an_error() {
    let full = std::fs::File::options()
        .write(true)
        .open("/dev/full")
        .unwrap();
    let output = program(&["status"]).stdout(full).output().unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains("Could not write"));
}

#[test]
fn help_after_the_option_delimiter_is_a_project_name() {
    for name in ["--help", "-h"] {
        let output = command(&["projects", "create", "--", name]);
        assert!(output.stdout.is_empty());
        assert_eq!(output.status.code(), Some(1));
        assert!(String::from_utf8_lossy(&output.stderr).contains("fleetfrog login"));
    }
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
