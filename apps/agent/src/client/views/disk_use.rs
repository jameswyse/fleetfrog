use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bar, bytes, counted};
use super::{read, repo_name, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

const BAR: usize = 16;

pub fn package_caches(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    if let Some(message) = answer["message"].as_str() {
        page.title(one_line(message));
        return Some(());
    }
    let caches = answer["caches"].as_array()?;
    if caches.is_empty() {
        page.title("No package caches found.");
    }
    for cache in caches {
        let tool = cache["tool"].as_str()?;
        let name = match tool {
            "pnpm" => "pnpm store",
            "go" => "Go build cache",
            _ => return None,
        };
        page.title(format!("{name} · {}", bytes(cache["bytes"].as_f64()?)));
        for path in std::iter::once(&cache["path"]).chain(cache["otherPaths"].as_array()?) {
            page.prose(2, Tone::Plain, &one_line(path.as_str()?), None);
        }
        if let Some(message) = cache["blocked"].as_str() {
            page.prose(2, Tone::Warning, &one_line(message), None);
        } else {
            page.hint(
                "Ask for approval with",
                format!(
                    "fleetfrog caches cleanup --machine {} --tool {tool} --stamp {}",
                    shell_word(input["machine"].as_str()?),
                    shell_word(cache["stamp"].as_str()?)
                ),
            );
        }
    }
    Some(())
}

#[derive(Deserialize)]
struct DiskUse {
    name: String,
    blocked: Option<String>,
    measurement: Measurement,
    latest: Option<Latest>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Measurement {
    state: String,
    started_at: Option<Utc>,
    message: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Latest {
    measured_at: Option<Utc>,
    disk: Disk,
    groups: Vec<Group>,
    #[serde(default)]
    other_large_items: Vec<LargeItem>,
    #[serde(default)]
    local_snapshots: u64,
    unchanged_for_a_month: Amount,
    largest_copies: Vec<Copy>,
    copies: Amount,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Disk {
    name: String,
    total_bytes: f64,
    used_bytes: f64,
    #[serde(default)]
    nearly_full: bool,
}

#[derive(Deserialize)]
struct Group {
    kind: String,
    bytes: f64,
    #[serde(default)]
    incomplete: bool,
}

#[derive(Deserialize)]
struct LargeItem {
    path: String,
    kind: String,
    bytes: f64,
    #[serde(default)]
    incomplete: bool,
}

#[derive(Deserialize)]
struct Amount {
    total: u64,
    bytes: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Copy {
    repository_key: String,
    path: String,
    bytes: f64,
    private_bytes: Option<f64>,
    rebuildable_bytes: f64,
    private_rebuildable_bytes: Option<f64>,
    changed_at: Option<Utc>,
    #[serde(default)]
    incomplete: bool,
}

fn label(kind: &str) -> &str {
    match kind {
        "repositories" => "Repos",
        "rebuildable" => "Dependencies and build output",
        "sessions" => "Agent sessions",
        "containers" => "Containers",
        "package-caches" => "Package caches",
        "trash" => "Trash",
        "archive" => "Archive",
        other => other,
    }
}

fn size(value: f64, incomplete: bool) -> String {
    if incomplete {
        format!("over {}", bytes(value))
    } else {
        bytes(value)
    }
}

fn rebuildable(copy: &Copy) -> String {
    if copy.rebuildable_bytes == 0.0 {
        return String::new();
    }
    let total = bytes(copy.rebuildable_bytes);
    match copy.private_rebuildable_bytes {
        Some(private) if private < copy.rebuildable_bytes => {
            format!("{total} ({} private)", bytes(private))
        }
        _ => total,
    }
}

fn largest(page: &mut Page, indent: usize, copies: &[Copy]) {
    let show_private = copies
        .iter()
        .any(|copy| copy.private_bytes.is_some_and(|value| value < copy.bytes));
    let rows: Vec<Vec<Cell>> = copies
        .iter()
        .map(|copy| {
            vec![
                cell(repo_name(&copy.repository_key)).strong(),
                cell(size(copy.bytes, copy.incomplete)),
                cell(
                    copy.private_bytes
                        .filter(|_| show_private)
                        .map(bytes)
                        .unwrap_or_default(),
                ),
                cell(rebuildable(copy)),
                cell(when(page, copy.changed_at)).quiet(),
                cell(&copy.path).quiet(),
            ]
        })
        .collect();
    page.table(
        indent,
        &[
            column("REPO").shrinks_to(14),
            column("SIZE").right(),
            column("PRIVATE").right().optional(),
            column("REBUILDABLE").right().optional(),
            column("CHANGED").optional(),
            column("FOLDER").shrinks_to(14).keeps_end().optional(),
        ],
        &rows,
    );
}

fn large_items(page: &mut Page, latest: &Latest) {
    if !latest.other_large_items.is_empty() {
        page.heading("Other large files and folders");
        let rows: Vec<Vec<Cell>> = latest
            .other_large_items
            .iter()
            .map(|item| {
                vec![
                    cell(size(item.bytes, item.incomplete)).strong(),
                    cell(one_line(&item.path)),
                    cell(match item.kind.as_str() {
                        "rebuildable" => "Can be rebuilt",
                        "temporary" => "Temporary files",
                        _ => "",
                    })
                    .quiet(),
                ]
            })
            .collect();
        page.table(
            0,
            &[
                column("SIZE").right(),
                column("PATH").shrinks_to(14).keeps_end(),
                column("").optional(),
            ],
            &rows,
        );
    }
    if latest.disk.nearly_full && latest.local_snapshots > 0 {
        page.note(format!(
            "{}. Deleted files stay on the disk until their snapshots go. To delete snapshots, open Disk Utility and choose View › Show APFS Snapshots.",
            counted(
                latest.local_snapshots,
                "Time Machine snapshot",
                "Time Machine snapshots"
            )
        ));
        page.gap();
    }
}

pub fn show(page: &mut Page, current: &Value) -> Option<()> {
    let disk: DiskUse = read(current)?;
    let name = shell_word(&disk.name);
    page.title(&disk.name);
    if let Some(latest) = &disk.latest {
        page.facts(
            0,
            &[
                &format!(
                    "{} used of {} on {}",
                    bytes(latest.disk.used_bytes),
                    bytes(latest.disk.total_bytes),
                    latest.disk.name
                ),
                &format!("measured {}", when(page, latest.measured_at)),
            ],
            None,
        );
        page.gap();
        let rows: Vec<Vec<Cell>> = latest
            .groups
            .iter()
            .map(|group| {
                vec![
                    cell(label(&group.kind)),
                    cell(size(group.bytes, group.incomplete)).strong(),
                    cell(bar(group.bytes / latest.disk.used_bytes.max(1.0), BAR)).quiet(),
                ]
            })
            .collect();
        page.table(
            0,
            &[
                column("").shrinks_to(14),
                column("").right(),
                column("").optional(),
            ],
            &rows,
        );
        large_items(page, latest);
        if !latest.largest_copies.is_empty() {
            page.heading("Largest repos");
            largest(page, 0, &latest.largest_copies);
        }
        let unchanged = &latest.unchanged_for_a_month;
        if unchanged.total > 0 {
            page.note(format!(
                "{} unchanged for a month, {} in all.",
                counted(unchanged.total, "copy", "copies"),
                bytes(unchanged.bytes)
            ));
        }
        if latest.copies.total > latest.largest_copies.len() as u64 {
            page.hint(
                &format!(
                    "See all {} with",
                    counted(latest.copies.total, "copy", "copies")
                ),
                format!("fleetfrog actions disk-use-copies --target {name}"),
            );
        }
    }
    let state = &disk.measurement;
    if state.state == "Measuring" {
        page.note(format!(
            "Measuring now, started {}.",
            when(page, state.started_at)
        ));
        page.hint(
            "Look again with",
            format!("fleetfrog actions disk-use --target {name}"),
        );
        return Some(());
    }
    if let Some(message) = &state.message {
        page.gap();
        page.prose(
            0,
            Tone::Bad,
            &format!("The last try failed: {}", one_line(message)),
            None,
        );
    }
    if let Some(blocked) = &disk.blocked {
        page.gap();
        page.prose(0, Tone::Warning, blocked, None);
        return Some(());
    }
    if disk.latest.is_none() {
        page.note("Not measured yet. It can take several minutes.");
    }
    page.hint(
        if disk.latest.is_some() {
            "Measure it again with"
        } else {
            "Start with"
        },
        format!("fleetfrog actions run disk-use --target {name} change=Start"),
    );
    page.note("Use change=Copies to measure just the repos.");
    Some(())
}

pub fn copies(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    if current["state"] == "Measuring" {
        page.title("Still measuring repo copies. Check again later.");
        return Some(());
    }
    if current["state"] == "Failed" {
        page.title("The measurement failed.");
        page.note(one_line(current["message"].as_str()?));
        return Some(());
    }
    if current["incomplete"] == true {
        page.note("The scan was incomplete. Sizes may be higher.");
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Copies {
        measured_at: Option<Utc>,
        copies: Vec<Copy>,
    }
    let Copies {
        measured_at,
        copies,
    } = read(current)?;
    if copies.is_empty() {
        page.title(if measured_at.is_some() {
            "The last measurement found no repos."
        } else {
            "Not measured yet."
        });
        page.hint(
            "Measure it with",
            format!(
                "fleetfrog actions run disk-use --target {} change=Start",
                shell_word(typed(input, "target"))
            ),
        );
        return Some(());
    }
    largest(page, 0, &copies);
    page.note(format!(
        "{}, measured {}.",
        counted(copies.len() as u64, "copy", "copies"),
        when(page, measured_at)
    ));
    Some(())
}

pub fn question(current: &Value, change: &Value) -> Option<String> {
    let name = one_line(current["name"].as_str()?);
    Some(if change["change"] == "Copies" {
        format!("Measure the repo copies on {name}?")
    } else if change["change"] == "Stop" {
        format!("Stop measuring {name}? The last result stays.")
    } else {
        format!("Measure what fills {name}'s main disk? It can take several minutes.")
    })
}

pub fn started(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    if answer["result"]["state"] == "MeasuringCopies" {
        page.title("Started measuring repo copies.");
        page.hint(
            "See the result with",
            format!(
                "fleetfrog actions disk-use-copies --target {}",
                shell_word(typed(input, "target"))
            ),
        );
        return Some(());
    }
    if answer["result"].is_null() {
        page.title("Stopped measuring. The last result stays.");
        return Some(());
    }
    if answer["result"]["state"] == "Failed" {
        page.title("The measurement failed.");
        page.prose(
            0,
            Tone::Bad,
            &one_line(answer["result"]["message"].as_str()?),
            None,
        );
        return Some(());
    }
    page.title("Started measuring. It can take several minutes.");
    page.hint(
        "See the result with",
        format!(
            "fleetfrog actions disk-use --target {}",
            shell_word(typed(input, "target"))
        ),
    );
    Some(())
}
