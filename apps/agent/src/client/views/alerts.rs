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

pub fn list(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let Alerts { alerts, past } = read(answer)?;
    if alerts.is_empty() {
        page.note("Nothing needs attention.");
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
        page.note("No alerts have ended yet.");
    }
    for alert in &past {
        let ended = format!("ended {}", when(page, alert.ended_at));
        page.prose(0, Tone::Plain, &one_line(&alert.title), None);
        page.facts(2, &[&one_line(&alert.detail), &ended], None);
    }
    Some(())
}
