use super::super::page::{Page, one_line};
use super::super::terminal::Tone;
use super::super::values::bytes;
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
    image_bytes: Option<f64>,
    #[serde(default)]
    checking_updates: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    machine_id: String,
    name: String,
    status: String,
    id: String,
    container: Option<Container>,
    size: Option<f64>,
}

#[derive(Deserialize)]
struct Container {
    update: Option<Update>,
    replacement: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Update {
    status: String,
    checked_at: Utc,
    managed_by: Option<String>,
}

pub fn check_updates(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    answer["requested"].as_bool()?.then_some(())?;
    page.title("Image update check requested.");
    page.hint("Check the results with", "fleetfrog containers list");
    Some(())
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
        if rows.is_empty() && machine.status == "Ready" && !machine.checking_updates {
            continue;
        }
        page.heading(one_line(&machine.name));
        let sampled = when(page, machine.sampled_at);
        page.facts(0, &[&machine.status, &sampled], None);
        if let Some(total) = machine.image_bytes {
            page.note(format!("{} across all images", bytes(total)));
        }
        if machine.checking_updates {
            page.note("Checking for updates…");
        }
        for item in rows {
            page.prose(2, Tone::Plain, &one_line(&item.name), None);
            let size = item.size.map(bytes).unwrap_or_default();
            page.facts(
                4,
                &[&one_line(&item.status), &size],
                Some(&one_line(&item.id)),
            );
            if let Some(state) = item
                .container
                .as_ref()
                .and_then(|c| c.replacement.as_deref())
            {
                page.facts(4,&[match state{
                    "previous"=>"Previous version. Review recovery with containers update --restore.",
                    "failed"=>"Failed update. Check shared data before restoring the previous version.",
                    "updating"=>"Service update in progress",
                    _=>"Check the service on the machine",
                }],None);
            } else if let Some(update) = item.container.as_ref().and_then(|c| c.update.as_ref()) {
                let status = match update.status.as_str() {
                    "available" => "Update available",
                    "current" => "Up to date",
                    "signIn" => "Cannot check images that require registry sign-in",
                    "rateLimited" => "Registry rate limit reached",
                    "local" => "Built on this machine",
                    "unverified" => "Cannot check for image updates",
                    "pinned" => "Image pinned by digest",
                    _ => "Couldn't check for updates",
                };
                let managed = update
                    .managed_by
                    .as_ref()
                    .map(|tool| format!("Managed by {}", one_line(tool)))
                    .unwrap_or_default();
                page.facts(
                    4,
                    &[status, &when(page, Some(update.checked_at)), &managed],
                    None,
                );
            }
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
