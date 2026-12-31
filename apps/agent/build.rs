//! The release and Windows agent workflows set `FLEETFROG_RELEASE=1`, which lets the binary replace
//! itself with a newer release. One built from source is updated with Git.

fn main() {
    println!("cargo::rerun-if-changed=package.json");
    println!("cargo::rerun-if-env-changed=FLEETFROG_RELEASE");
    println!("cargo::rerun-if-env-changed=FLEETFROG_COMMIT");
    println!("cargo::rerun-if-env-changed=FLEETFROG_TRAY");
    println!("cargo::rustc-check-cfg=cfg(fleetfrog_release)");

    if std::env::var("FLEETFROG_RELEASE").is_ok_and(|value| value == "1") {
        println!("cargo::rustc-cfg=fleetfrog_release");
    }

    if let Ok(commit) = std::env::var("FLEETFROG_COMMIT")
        && !commit.is_empty()
    {
        println!("cargo::rustc-env=FLEETFROG_AGENT_COMMIT={commit}");
    }

    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|system| system == "windows") {
        build_in_tray();
    }

    let manifest = std::fs::read_to_string("package.json").expect("package.json is readable");
    let after_key = &manifest[manifest
        .find("\"version\"")
        .expect("package.json has a version")
        + "\"version\"".len()..];
    let start = after_key.find('"').expect("the version is a string") + 1;
    let length = after_key[start..]
        .find('"')
        .expect("the version string ends");

    println!(
        "cargo::rustc-env=FLEETFROG_AGENT_VERSION={}",
        &after_key[start..start + length]
    );
}

fn build_in_tray() {
    let tray = std::env::var("FLEETFROG_TRAY").map_or_else(
        |_| Vec::new(),
        |path| {
            println!("cargo::rerun-if-changed={path}");
            std::fs::read(&path).expect("FLEETFROG_TRAY is the path of a built fleetfrog-tray.exe")
        },
    );
    let folder = std::env::var("OUT_DIR").expect("Cargo sets OUT_DIR");

    std::fs::write(
        std::path::Path::new(&folder).join("fleetfrog-tray.exe"),
        tray,
    )
    .expect("the build can write its own files");
}
