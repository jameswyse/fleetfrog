use std::{fs, process::Command};

#[test]
fn a_restrictive_creation_mask_does_not_block_later_denials() {
    let home = std::env::temp_dir().join(format!("fleetfrog-policy-{}", std::process::id()));
    fs::create_dir(&home).unwrap();
    let agent = env!("CARGO_BIN_EXE_fleetfrog");
    let output = Command::new("sh")
        .args([
            "-c",
            r#"umask 0277 && "$1" agent deny cleanup && umask 0077 && "$1" agent deny update"#,
            "sh",
            agent,
        ])
        .env("HOME", &home)
        .env("XDG_STATE_HOME", &home)
        .env("FLEETFROG_CONFIG_DIR", &home)
        .output()
        .unwrap();
    let policy = fs::read(home.join("policy.json"));
    fs::remove_dir_all(home).unwrap();

    assert!(output.status.success(), "{output:?}");
    let policy: serde_json::Value = serde_json::from_slice(&policy.unwrap()).unwrap();
    assert_eq!(
        policy["allowedTiers"],
        serde_json::json!(["repositories", "git", "sessions"])
    );
}
