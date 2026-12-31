pub const AGENT_VERSION: &str = env!("FLEETFROG_AGENT_VERSION");
pub const AGENT_COMMIT: Option<&str> = option_env!("FLEETFROG_AGENT_COMMIT");

pub fn agent_build() -> String {
    match AGENT_COMMIT {
        Some(commit) => format!("{AGENT_VERSION} ({commit})"),
        None => AGENT_VERSION.to_string(),
    }
}

/// Node's name for the processor architecture.
pub fn architecture() -> String {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        "arm" => "arm",
        "powerpc64" => "ppc64",
        "s390x" => "s390x",
        "riscv64" => "riscv64",
        "loongarch64" => "loong64",
        other => other,
    }
    .to_string()
}
