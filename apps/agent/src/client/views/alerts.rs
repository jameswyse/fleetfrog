use super::super::page::{Page, one_line};
use super::super::terminal::Tone;
use super::{read, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Alerts {
    alerts: Vec<Alert>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Alert {
    level: String,
    title: String,
    detail: String,
    link: String,
    started_at: Option<Utc>,
}

pub fn list(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let Alerts { alerts } = read(answer)?;
    if alerts.is_empty() {
        page.note("Nothing needs attention.");
        return Some(());
    }
    for alert in &alerts {
        let tone = if alert.level == "critical" {
            Tone::Bad
        } else {
            Tone::Warning
        };
        let started = when(page, alert.started_at);
        page.prose(0, tone, &one_line(&alert.title), None);
        page.facts(2, &[&one_line(&alert.detail), &started], None);
        page.link(2, &alert.link);
    }
    Some(())
}
