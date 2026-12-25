use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::process::run_tool;

const READ_INTERVAL: Duration = Duration::from_secs(10 * 60);
const PATIENCE: Duration = Duration::from_secs(5);
const PROGRAMS: [&str; 2] = [
    "tailscale",
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
];

#[derive(Deserialize)]
struct Status {
    #[serde(rename = "Self")]
    own: Device,
}

#[derive(Deserialize)]
struct Device {
    #[serde(rename = "ID")]
    id: String,
}

fn parse_node(status: &str) -> Option<String> {
    serde_json::from_str::<Status>(status)
        .ok()
        .map(|status| status.own.id)
        .filter(|id| !id.is_empty())
}

async fn ask() -> Option<String> {
    for program in PROGRAMS {
        if let Ok(status) = run_tool(program, "/", &["status", "--json", "--peers=false"]).await {
            return parse_node(&status);
        }
    }

    None
}

#[derive(Default)]
pub struct NodeReader {
    last: Option<(String, Instant)>,
}

impl NodeReader {
    pub async fn read(&mut self) -> Option<String> {
        let is_recent = self
            .last
            .as_ref()
            .is_some_and(|(_, read_at)| read_at.elapsed() < READ_INTERVAL);

        if !is_recent && let Ok(Some(node)) = tokio::time::timeout(PATIENCE, ask()).await {
            self.last = Some((node, Instant::now()));
        }

        self.last.as_ref().map(|(node, _)| node.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_machine_signed_out_of_tailscale_has_no_node() {
        assert_eq!(
            parse_node(r#"{"BackendState":"Running","Self":{"ID":"n292kg92CNTRL","Online":true}}"#),
            Some("n292kg92CNTRL".into())
        );
        assert_eq!(
            parse_node(r#"{"BackendState":"NeedsLogin","Self":{"ID":""}}"#),
            None
        );
        assert_eq!(
            parse_node(r#"{"BackendState":"NoState","Self":null}"#),
            None
        );
    }
}
