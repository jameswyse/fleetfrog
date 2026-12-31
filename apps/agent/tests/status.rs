use std::process::Command;

#[test]
fn keeps_the_pairing_and_implicit_cleanup_denial_from_an_older_agent() {
    let output = Command::new(env!("CARGO_BIN_EXE_fleetfrog"))
        .env("FLEETFROG_CONFIG_DIR", "tests/fixtures/paired")
        .arg("status")
        .output()
        .unwrap();

    assert!(output.status.success(), "{output:?}");
    let status = String::from_utf8(output.stdout).unwrap();
    assert!(status.contains("wss://hub.example.test/agent"));
    assert!(status.contains("0f8fad5b-d9cb-469f-a165-70867728950e"));
    assert!(status.contains("\"certificatePinned\":true"));
    let data: serde_json::Value = serde_json::from_str(&status).unwrap();
    assert_eq!(
        data["agent"]["allowed"],
        serde_json::json!(["repositories", "git", "update", "sessions"])
    );
    assert_eq!(data["client"], serde_json::Value::Null);
    assert!(!status.contains("fixture-only"));
}
