pub const AGENT_VERSION: &str = env!("FLEETFROG_AGENT_VERSION");
pub const AGENT_COMMIT: Option<&str> = option_env!("FLEETFROG_AGENT_COMMIT");

pub fn agent_build() -> String {
    match AGENT_COMMIT {
        Some(commit) => format!("{AGENT_VERSION} ({commit})"),
        None => AGENT_VERSION.to_string(),
    }
}
