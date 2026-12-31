#![cfg(target_os = "macos")]

use std::path::Path;
use std::process::Command;

fn run(program: &str, arguments: &[&str]) -> String {
    let output = Command::new(program).args(arguments).output().unwrap();

    assert!(
        output.status.success(),
        "{program} {arguments:?}: {output:?}"
    );
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn the_packaged_app_runs_from_its_disk_image() {
    let agent = env!("CARGO_BIN_EXE_fleetfrog");
    let folder = std::env::temp_dir().join(format!("fleetfrog-mac-app-{}", std::process::id()));
    let place = |name: &str| folder.join(name).to_string_lossy().into_owned();
    let (app, image, mounted) = (place("FleetFrog.app"), place("app.dmg"), place("mounted"));

    std::fs::create_dir_all(&folder).unwrap();
    run(agent, &["write-unsigned-app", &app]);
    run("/usr/bin/codesign", &["--force", "--sign", "-", &app]);
    run(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../scripts/release/make-disk-image.sh"
        ),
        &[&app, &image],
    );
    run(
        "/usr/bin/hdiutil",
        &[
            "attach",
            "-readonly",
            "-nobrowse",
            "-mountpoint",
            &mounted,
            &image,
        ],
    );

    let packaged = format!("{mounted}/FleetFrog.app");
    let sealed = Command::new("/usr/bin/codesign")
        .args(["--verify", "--strict", &packaged])
        .status();
    let version = Command::new(format!("{packaged}/Contents/MacOS/FleetFrog"))
        .arg("--version")
        .output();
    let applications = std::fs::read_link(format!("{mounted}/Applications"));

    run("/usr/bin/hdiutil", &["detach", "-force", &mounted]);
    std::fs::remove_dir_all(&folder).unwrap();

    assert!(sealed.unwrap().success());
    assert_eq!(
        String::from_utf8(version.unwrap().stdout).unwrap(),
        run(agent, &["--version"])
    );
    assert_eq!(applications.unwrap(), Path::new("/Applications"));
}
