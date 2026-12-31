mod actions;
#[cfg(target_os = "macos")]
mod apple_sensors;
mod audit;
mod cancel;
mod checkout_disks;
mod client;
mod coding_agents;
mod commands;
mod config;
mod connection;
mod containers;
mod core_protocol;
mod cpu_temperature;
mod cpu_usage;
mod discovery;
mod disk_use;
mod disks;
mod features;
mod files;
mod folders;
mod git;
mod github;
mod gpu_usage;
mod history;
mod http;
mod hub;
mod inspect;
mod installed_programs;
mod instance;
mod limits;
mod live_usage;
#[cfg(test)]
mod local_files_tests;
mod log;
#[cfg(target_os = "macos")]
mod mach_host;
mod machine;
mod management;
mod memory_usage;
#[cfg(target_os = "macos")]
mod menu_bar;
#[cfg(not(target_os = "macos"))]
#[path = "menu_bar/absent.rs"]
mod menu_bar;
mod network_usage;
mod output;
mod pairing;
mod paths;
mod policy;
mod private_folders;
mod process;
#[cfg(target_os = "macos")]
mod process_memory;
mod processor;
mod protocol;
#[cfg(test)]
mod repository_tests;
mod scan_pace;
mod scanner;
mod service;
mod silent_drives;
#[cfg(target_os = "macos")]
mod startup_volume;
mod store;
mod t3_code;
mod tailscale;
#[cfg(test)]
mod test_support;
mod time;
mod transfer;
mod update;
mod usage;
mod version;

use std::io::Write;
use std::process::ExitCode;

fn random_suffix() -> String {
    use aws_lc_rs::rand::SecureRandom;

    let mut bytes = [0u8; 8];

    aws_lc_rs::rand::SystemRandom::new()
        .fill(&mut bytes)
        .expect("the system has randomness");
    hex(&bytes).collect()
}

fn hex(bytes: &[u8]) -> impl Iterator<Item = char> {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";

    bytes.iter().flat_map(|byte| {
        [
            DIGITS[usize::from(byte >> 4)].into(),
            DIGITS[usize::from(byte & 15)].into(),
        ]
    })
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes);
    hex(digest.as_ref()).collect()
}

#[test]
fn sha256_keeps_leading_zeroes_and_lowercase_digits() {
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(hex(&[0, 1, 15, 16, 255]).collect::<String>(), "00010f10ff");
}

/// Explains an expected failure on standard error and marks the process as failed.
fn report_failure(message: &str) -> ExitCode {
    let _ = writeln!(std::io::stderr(), "{message}");
    ExitCode::FAILURE
}

fn usage_error(message: &str) -> ExitCode {
    let _ = writeln!(
        std::io::stderr(),
        "{message}\nRun `fleetfrog --help` to see every command."
    );
    ExitCode::from(2)
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("the async runtime starts")
}

fn main() -> ExitCode {
    commands::main()
}
