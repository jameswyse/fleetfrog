use super::super::page::{Page, one_line};
use super::super::terminal::Tone;
use super::{read, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct List {
    machines: Vec<Machine>,
    items: Vec<Item>,
    next_offset: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Machine {
    machine_id: String,
    name: String,
    status: String,
    sampled_at: Option<Utc>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    machine_id: String,
    name: String,
    status: String,
    id: String,
}

pub fn list(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let List {
        machines,
        items,
        next_offset,
    } = read(answer)?;
    for machine in machines {
        let rows: Vec<_> = items
            .iter()
            .filter(|i| i.machine_id == machine.machine_id)
            .collect();
        if rows.is_empty() && machine.status == "Ready" {
            continue;
        }
        page.heading(one_line(&machine.name));
        let sampled = when(page, machine.sampled_at);
        page.facts(0, &[&machine.status, &sampled], None);
        for item in rows {
            page.prose(2, Tone::Plain, &one_line(&item.name), None);
            page.facts(4, &[&one_line(&item.status)], Some(&one_line(&item.id)));
        }
    }
    if items.is_empty() {
        page.note("No matching resources.");
    }
    if let Some(offset) = next_offset {
        page.hint("Next page", format!("--offset {offset}"));
    }
    Some(())
}

pub fn control(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let changed: Vec<String> = read(&answer["changed"])?;
    for name in changed {
        page.prose(0, Tone::Plain, &one_line(&name), None);
    }
    if let Some(problem) = answer["problem"].as_str() {
        page.note(one_line(problem));
    }
    Some(())
}

pub fn logs(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    if let Some(problem) = answer["problem"].as_str() {
        page.note(one_line(problem));
        return Some(());
    }
    if answer["limited"].as_bool()? {
        page.note("Docker output was shortened.");
    }
    let entries = answer["entries"].as_array()?;
    if entries.is_empty() {
        page.note("No log lines in this period.");
    }
    for line in entries {
        let stderr = if line["stderr"].as_bool()? {
            "stderr "
        } else {
            ""
        };
        page.prose(
            0,
            Tone::Plain,
            &one_line(&format!(
                "{} {stderr}{}",
                line["at"].as_str()?,
                line["text"].as_str()?
            )),
            None,
        );
    }
    Some(())
}
