use super::super::page::{Page, one_line};
use super::super::terminal::Tone;
use super::{read, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Alerts {
    alerts: Vec<Alert>,
    past: Option<Vec<Alert>>,
    next: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Alert {
    id: String,
    level: String,
    title: String,
    detail: String,
    link: String,
    started_at: Option<Utc>,
    ended_at: Option<Utc>,
    #[serde(default)]
    dismissed: bool,
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Alerts { alerts, past, next } = read(answer)?;
    let filtered = input.get("conditions").is_some() || input.get("machines").is_some();
    if alerts.is_empty() {
        page.note(if filtered {
            "No active alerts match."
        } else {
            "Nothing needs attention."
        });
    }
    for alert in &alerts {
        let tone = match alert.level.as_str() {
            _ if alert.dismissed => Tone::Quiet,
            "critical" => Tone::Bad,
            _ => Tone::Warning,
        };
        let dismissed = if alert.dismissed { "dismissed" } else { "" };
        let started = when(page, alert.started_at);
        page.prose(0, tone, &one_line(&alert.title), None);
        page.facts(2, &[&one_line(&alert.detail), &started, dismissed], None);
        page.facts(2, &[], Some(&alert.id));
        page.link(2, &alert.link);
    }
    let Some(past) = past else {
        return Some(());
    };
    page.heading("Past");
    if past.is_empty() {
        page.note(if input.get("before").is_some() {
            "No older alerts match."
        } else if filtered {
            "No past alerts match."
        } else {
            "No alerts have ended yet."
        });
    }
    for alert in &past {
        let ended = format!("ended {}", when(page, alert.ended_at));
        page.prose(0, Tone::Plain, &one_line(&alert.title), None);
        page.facts(2, &[&one_line(&alert.detail), &ended], None);
    }
    if let Some(id) = next {
        page.hint("For older alerts, repeat with", format!("--before {id}"));
    }
    Some(())
}
