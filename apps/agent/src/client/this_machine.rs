use super::page::{Page, cell};
use super::terminal::{Screen, Tone};
use crate::config::AgentConfig;
use crate::policy::{self, AgentPolicy};
use crate::{audit, config, service, version};

pub struct Status<'a> {
    pub client: Option<&'a str>,
    pub pairing: Option<&'a AgentConfig>,
    pub policy: &'a AgentPolicy,
    pub service: Option<Result<bool, String>>,
    pub kept_here: Result<String, String>,
}

pub fn text(screen: &Screen, status: &Status) -> String {
    let mut page = Page::new(screen);
    if let Some(client) = status.client {
        page.pairs(0, &[("Sign-in", cell(client))]);
        page.gap();
    }
    page.title(format!("Agent {}", version::agent_build()));
    let Some(pairing) = status.pairing else {
        page.prose(
            0,
            Tone::Plain,
            "This machine isn't paired with a hub.",
            None,
        );
        page.note("To pair it, open the dashboard, choose Fleet › Add machine and run the command it gives you here.");
        return page.finish();
    };
    let tiers: Vec<&str> = status
        .policy
        .allowed_tiers
        .iter()
        .map(|tier| tier.as_str())
        .collect();
    let service = match &status.service {
        Some(Ok(true)) => cell("running"),
        Some(Ok(false)) => cell("not running").tone(Tone::Bad),
        Some(Err(error)) => cell(format!("couldn't be checked: {error}")).tone(Tone::Warning),
        None => cell(""),
    };
    let kept_here = match &status.kept_here {
        Ok(folders) => cell(folders),
        Err(error) => cell(format!("everywhere, because {error}")).tone(Tone::Warning),
    };
    page.pairs(
        2,
        &[
            ("Service", service),
            ("Hub", cell(&pairing.agent_url)),
            (
                "Allows",
                cell(if tiers.is_empty() {
                    "nothing".to_owned()
                } else {
                    tiers.join(", ")
                }),
            ),
            ("Keeps sessions from", kept_here),
            ("Machine ID", cell(&pairing.machine_id).quiet()),
            (
                "Certificate",
                cell(if pairing.certificate_pem.is_some() {
                    "pinned at pairing"
                } else {
                    "publicly trusted"
                })
                .quiet(),
            ),
            ("Log", cell(service::log_location()).quiet()),
            ("Record of actions", cell(audit::audit_log_path()).quiet()),
            ("Pairing file", cell(config::config_path()).quiet()),
            ("Policy file", cell(policy::policy_path()).quiet()),
        ],
    );
    if matches!(status.service, Some(Ok(false))) {
        page.hint("Start it with", "fleetfrog agent install");
    } else {
        page.hint(
            "Change what the hub can do here with",
            "fleetfrog agent allow <tier>",
        );
        page.hint("or", "fleetfrog agent deny <tier>");
    }
    if cfg!(target_os = "macos") {
        page.note(format!(
            "If the log says \"No route to host\", check local network access. {}",
            crate::pairing::LOCAL_NETWORK_HELP
        ));
    }
    page.finish()
}
