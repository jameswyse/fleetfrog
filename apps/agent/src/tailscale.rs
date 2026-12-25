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
    node: Option<String>,
    looked_at: Option<Instant>,
}

impl NodeReader {
    pub async fn read(&mut self) -> Option<String> {
        self.read_at(Instant::now(), ask()).await
    }

    async fn read_at(
        &mut self,
        now: Instant,
        answer: impl Future<Output = Option<String>>,
    ) -> Option<String> {
        let is_recent = self
            .looked_at
            .is_some_and(|looked_at| now.duration_since(looked_at) < READ_INTERVAL);

        if !is_recent {
            let found = tokio::time::timeout(PATIENCE, answer).await;
            self.looked_at = Some(now);

            if let Ok(Some(node)) = found {
                self.node = Some(node);
            }
        }

        self.node.clone()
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

    #[tokio::test]
    async fn tailscale_is_asked_every_ten_minutes_whatever_it_answers() {
        let mut reader = NodeReader::default();
        let mut now = Instant::now();
        let mut asked = 0;
        let mut seen = Vec::new();

        for answer in [None, Some("n1CNTRL"), None] {
            for _ in 0..10 {
                let node = reader
                    .read_at(now, async {
                        asked += 1;
                        answer.map(String::from)
                    })
                    .await;

                seen.push(node);
                now += Duration::from_secs(60);
            }
        }

        assert_eq!(asked, 3);
        assert_eq!(seen[..10], vec![None; 10]);
        assert_eq!(seen[10..], vec![Some("n1CNTRL".to_string()); 20]);
    }
}
