use super::super::page::{Page, one_line};
use super::super::terminal::Tone;
use super::super::values::{bytes, dollars, duration, memory, percent};
use crate::time::Utc;
use serde_json::Value;

fn cost(amount: f64, estimated: bool) -> String {
    let label = if estimated { " estimated" } else { "" };
    format!("{}{label} this month", dollars(amount))
}

fn details(page: &Page, item: &Value, at: Utc, estimated: bool) -> Vec<String> {
    let mut parts = Vec::new();
    for (key, label) in [("createdBy", "Created by"), ("startedWith", "Key name")] {
        if let Some(value) = item[key].as_str() {
            parts.push(format!("{label} {}", one_line(value)));
        }
    }
    if item["ciRunner"] == true {
        parts.push("CI runner".into());
    }
    if let Some(cpu) = item["vcpus"].as_f64() {
        parts.push(format!("{cpu} vCPUs"));
    }
    if let Some(size) = item["memoryBytes"].as_f64() {
        parts.push(format!("{} RAM", memory(size)));
    }
    if let Some(size) = item["disk"]["totalBytes"]
        .as_f64()
        .or_else(|| item["diskLimitBytes"].as_f64())
    {
        parts.push(format!("{} disk", bytes(size)));
    }
    for (reading, label) in [
        (&item["usage"]["cpuShare"], "CPU"),
        (&item["usage"]["memoryShare"], "Memory"),
        (&item["disk"]["share"], "Disk"),
        (&item["lifetime"]["peakCpuShare"], "Peak CPU"),
        (&item["lifetime"]["peakMemoryShare"], "Peak memory"),
    ] {
        if let Some(share) = reading.as_f64() {
            parts.push(format!("{label} {}", percent(share)));
        }
    }
    if let Some(start) = item["awakeSince"].as_str().and_then(Utc::parse) {
        parts.push(format!(
            "Up {}",
            duration((at.millis() - start.millis()).max(0) as f64)
        ));
    }
    if let Some(seconds) = item["lifetime"]["ranSeconds"].as_f64() {
        parts.push(format!("Ran {}", duration(seconds * 1000.)));
    }
    if let Some(end) = item["endedAt"].as_str().and_then(Utc::parse) {
        let label = if item["estimatedEnd"] == true {
            "Last seen"
        } else {
            "Ended"
        };
        parts.push(format!("{label} {}", page.screen.when(end)));
    }
    if item["stops"]["_tag"] == "OnlyWhenAsked" {
        parts.push("No auto-stop".into());
    } else if let Some(stop) = item["stops"]["time"].as_str().and_then(Utc::parse) {
        parts.push(format!(
            "Stops {} at {}",
            page.screen.date(stop),
            page.screen.clock(stop)
        ));
    }
    if let Some(rate) = item["dollarsPerHour"].as_f64() {
        parts.push(format!("${rate:.3} an hour"));
    }
    if let Some(amount) = item["dollarsThisMonth"].as_f64() {
        parts.push(cost(amount, estimated));
    }
    parts
}

pub fn show(page: &mut Page, provider: &Value) -> Option<()> {
    let source = provider["provider"].as_str()?;
    page.title(match source {
        "boat" => "Boat",
        "exeDev" => "exe.dev",
        "fly" => "Fly.io",
        other => other,
    });
    if provider["connected"] == false {
        page.note("Not connected");
        return Some(());
    }
    if provider["failed"] == true {
        page.prose(
            2,
            Tone::Warning,
            provider["failure"]
                .as_str()
                .unwrap_or("Couldn't read this provider."),
            None,
        );
    }
    let reading = &provider["reading"];
    if reading.is_null() {
        if provider["failed"] != true {
            page.note("Connected. No sandbox details available.");
        }
        return Some(());
    }
    let at = Utc::parse(reading["readAt"].as_str()?)?;
    let estimated = source == "fly";
    page.note(format!("Last read {}", page.screen.when(at)));
    let mut empty = true;
    for (group, status) in [
        ("awake", "running"),
        ("notAwake", "inactive"),
        ("ended", "ended"),
    ] {
        for item in reading[group].as_array()? {
            empty = false;
            let name = one_line(item["name"].as_str()?);
            let state = one_line(item["state"].as_str().unwrap_or(status));
            page.prose(2, Tone::Strong, &format!("{name} ({state})"), None);
            let parts = details(page, item, at, estimated);
            if !parts.is_empty() {
                page.prose(4, Tone::Plain, &parts.join(" · "), None);
            }
        }
    }
    if empty && provider["failed"] != true {
        page.note("No sandboxes");
    }
    if let Some(amount) = reading["thisMonth"]["dollars"].as_f64() {
        let label = if estimated {
            "Listed Sprites"
        } else {
            "Machine time at list price"
        };
        page.note(format!("{label} · {}", cost(amount, estimated)));
    }
    Some(())
}
