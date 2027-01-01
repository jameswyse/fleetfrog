//! The release and Windows agent workflows set `FLEETFROG_RELEASE=1`, which lets the binary replace
//! itself with a newer release. One built from source is updated with Git.

use std::path::PathBuf;
use std::process::Command;

fn build_settings_window() {
    const FOLDER: &str = "src/app_settings";
    const SOURCES: [&str; 6] = [
        "AppLocation.swift",
        "Setup.swift",
        "SettingsFiles.swift",
        "SettingsModel.swift",
        "SettingsSections.swift",
        "SettingsWindow.swift",
    ];
    const NEEDS_SWIFT: &str =
        "The agent needs Swift on a Mac. Install it with `xcode-select --install`.";

    println!("cargo::rerun-if-changed={FOLDER}");

    let output = std::env::var("OUT_DIR").expect("Cargo sets OUT_DIR");
    let xcrun = |arguments: &[&str]| {
        let answer = Command::new("xcrun")
            .args(arguments)
            .output()
            .expect(NEEDS_SWIFT);

        assert!(answer.status.success(), "{NEEDS_SWIFT}");
        PathBuf::from(
            String::from_utf8(answer.stdout)
                .expect("the path is text")
                .trim(),
        )
    };
    let libraries = xcrun(&["--find", "swiftc"])
        .parent()
        .expect("swiftc is in a folder")
        .join("../lib/swift/macosx");
    let clang_runtime =
        xcrun(&["clang", "-print-resource-dir"]).join("lib/darwin/libclang_rt.osx.a");
    let built = Command::new("xcrun")
        .args([
            "swiftc",
            "-emit-library",
            "-static",
            "-parse-as-library",
            "-O",
        ])
        .args(["-whole-module-optimization", "-swift-version", "5"])
        .args([
            "-module-name",
            "AppSettings",
            "-target",
            "arm64-apple-macosx11.0",
        ])
        .args(["-import-objc-header", &format!("{FOLDER}/bridge.h")])
        .args(["-o", &format!("{output}/libapp_settings.a")])
        .args(SOURCES.map(|source| format!("{FOLDER}/{source}")))
        .status()
        .expect(NEEDS_SWIFT);

    assert!(built.success(), "The settings window didn't compile");
    println!("cargo::rustc-link-search=native={output}");
    println!("cargo::rustc-link-search=native={}", libraries.display());
    println!("cargo::rustc-link-lib=static=app_settings");
    println!("cargo::rustc-link-arg={}", clang_runtime.display());
    println!("cargo::rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}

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

    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => build_settings_window(),
        Ok("windows") => build_in_tray(),
        _ => {}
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
