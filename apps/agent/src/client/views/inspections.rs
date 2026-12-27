use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bytes, count, counted};
use super::{read, typed};
use serde::Deserialize;
use serde_json::Value;

const NAMES: usize = 20;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Copy {
    machine: String,
    path: String,
    kind: String,
    branch: Option<String>,
    archived: bool,
    blocked: Option<String>,
}

pub fn copies(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    let copies: Vec<Copy> = read(current)?;
    let rows: Vec<Vec<Cell>> = copies
        .iter()
        .map(|copy| {
            vec![
                cell(&copy.machine).strong(),
                cell(copy.branch.as_deref().unwrap_or("no branch")),
                cell(match (copy.archived, copy.kind.as_str()) {
                    (true, _) => "archived",
                    (_, "Linked") => "worktree",
                    _ => "",
                })
                .quiet(),
                cell(if copy.blocked.is_some() {
                    "can't run"
                } else {
                    ""
                })
                .tone(Tone::Warning),
                cell(&copy.path).quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("MACHINE").shrinks_to(10),
            column("BRANCH").shrinks_to(12),
            column(""),
            column(""),
            column("FOLDER").shrinks_to(14).keeps_end(),
        ],
        &rows,
    );
    let mut reasons: Vec<&str> = Vec::new();
    for reason in copies.iter().filter_map(|copy| copy.blocked.as_deref()) {
        if !reasons.contains(&reason) {
            reasons.push(reason);
        }
    }
    if !reasons.is_empty() {
        page.heading("Why some can't run");
        for reason in reasons {
            page.prose(2, Tone::Plain, reason, None);
        }
    }
    if let Some(copy) = copies.iter().find(|copy| copy.blocked.is_none()) {
        page.note(format!(
            "Check what only one copy holds with fleetfrog actions run inspect --target {} {} {}",
            shell_word(typed(input, "target")),
            shell_word(&format!("machine-id={}", copy.machine)),
            shell_word(&format!("path={}", copy.path)),
        ));
    }
    Some(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Found {
    #[serde(default)]
    nothing_unique: bool,
    #[serde(default)]
    unpushed_commits: u64,
    #[serde(default)]
    unpushed_branches: u64,
    #[serde(default)]
    unreachable_commits: u64,
    #[serde(default)]
    unpushed_tags: u64,
    #[serde(default)]
    stashes: u64,
    #[serde(default)]
    submodules: u64,
    #[serde(default)]
    linked_worktrees: u64,
    #[serde(default)]
    broken_worktrees: u64,
    changed_files: u64,
    untracked_files: u64,
    ignored: u64,
    caches: Caches,
    operation: Option<String>,
    remote: Option<Value>,
    size_bytes: Option<f64>,
    missing: Option<Value>,
    locked: Option<String>,
    nested_repository: Option<String>,
    deletion_problem: Option<String>,
}

#[derive(Deserialize)]
struct Caches {
    total: u64,
    bytes: f64,
}

fn unfinished(page: &mut Page, current: &Value, area: &str, id: &str) -> Option<bool> {
    page.title(format!(
        "{} on {}",
        one_line(current["path"].as_str()?),
        one_line(current["name"].as_str()?)
    ));
    match current["state"].as_str()? {
        "Checking" => {
            page.note(format!(
                "Still checking. Look again with fleetfrog actions {area} --target {id}"
            ));
            Some(true)
        }
        "Failed" => {
            page.prose(0, Tone::Bad, current["message"].as_str()?, None);
            Some(true)
        }
        _ => Some(false),
    }
}

pub fn counts(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let current = &answer["current"];
    let id = answer["inspectionId"]
        .as_str()
        .unwrap_or(typed(input, "target"));
    if unfinished(page, current, "inspection", id)? {
        return Some(());
    }
    let found: Found = read(current)?;
    let size = found.size_bytes.map(bytes).unwrap_or_default();
    page.facts(0, &[&size], None);
    let amount = |value: u64, one: &str, many: &str| {
        (value > 0)
            .then(|| counted(value, one, many))
            .unwrap_or_default()
    };
    let only_here: Vec<String> = [
        amount(
            found.unpushed_commits,
            "unpushed commit",
            "unpushed commits",
        ),
        amount(
            found.unpushed_branches,
            "unpushed branch",
            "unpushed branches",
        ),
        amount(
            found.unreachable_commits,
            "commit on no branch",
            "commits on no branch",
        ),
        amount(found.unpushed_tags, "unpushed tag", "unpushed tags"),
        amount(found.stashes, "stash", "stashes"),
        amount(found.changed_files, "changed file", "changed files"),
        amount(found.untracked_files, "untracked file", "untracked files"),
        amount(found.ignored, "ignored file", "ignored files"),
        found
            .operation
            .map(|operation| format!("{} in progress", one_line(&operation)))
            .unwrap_or_default(),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect();
    if only_here.is_empty() {
        page.gap();
        page.say(
            Tone::Plain,
            if found.nothing_unique {
                "Everything here is also on the remote."
            } else {
                "Found no work that's only in this copy."
            },
        );
    } else {
        page.heading("Only in this copy");
        for part in &only_here {
            page.line(2, &[cell(part)]);
        }
    }
    let remote = found.remote.as_ref();
    let warnings = [
        match remote.and_then(|remote| remote["_tag"].as_str()) {
            Some("NoRemote") => "This repo has no remote.".into(),
            Some("Unreachable") => format!(
                "Couldn't reach the remote, so this can be out of date: {}",
                remote
                    .and_then(|remote| remote["message"].as_str())
                    .unwrap_or_default()
            ),
            _ => String::new(),
        },
        if found.missing.is_some() {
            "The folder is missing.".into()
        } else {
            String::new()
        },
        found
            .locked
            .map(|reason| format!("The worktree is locked. {reason}"))
            .unwrap_or_default(),
        found
            .nested_repository
            .map(|path| format!("It holds another repo: {path}"))
            .unwrap_or_default(),
        found.deletion_problem.unwrap_or_default(),
    ];
    if warnings.iter().any(|warning| !warning.is_empty()) {
        page.gap();
    }
    for warning in warnings.iter().filter(|warning| !warning.is_empty()) {
        page.prose(0, Tone::Warning, &one_line(warning), None);
    }
    let others = [
        amount(found.submodules, "submodule", "submodules"),
        amount(
            found.linked_worktrees,
            "linked worktree",
            "linked worktrees",
        ),
        amount(
            found.broken_worktrees,
            "broken worktree",
            "broken worktrees",
        ),
        if found.caches.total > 0 {
            format!(
                "{} that tools rebuild, {}",
                counted(found.caches.total, "folder", "folders"),
                bytes(found.caches.bytes)
            )
        } else {
            String::new()
        },
    ];
    if others.iter().any(|part| !part.is_empty()) {
        page.heading("Also here");
        for part in others.iter().filter(|part| !part.is_empty()) {
            page.line(2, &[cell(part)]);
        }
    }
    if found.unpushed_branches + found.ignored + found.caches.total > 0 {
        page.note(format!(
            "See the names and sizes with fleetfrog actions inspection-files --target {id}"
        ));
    }
    Some(())
}

pub fn names(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Names {
        #[serde(default)]
        unpushed_branches: Vec<Branch>,
        ignored: Ignored,
        caches: Vec<Sized>,
    }
    #[derive(Deserialize)]
    struct Branch {
        name: String,
        commits: u64,
    }
    #[derive(Deserialize)]
    struct Ignored {
        items: Vec<Sized>,
        total: u64,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Sized {
        path: String,
        size_bytes: f64,
    }
    if unfinished(page, current, "inspection-files", typed(input, "target"))? {
        return Some(());
    }
    let names: Names = read(current)?;
    let sized = |files: &[Sized]| {
        files
            .iter()
            .map(|file| (file.path.clone(), bytes(file.size_bytes)))
            .collect::<Vec<_>>()
    };
    let branches: Vec<_> = names
        .unpushed_branches
        .iter()
        .map(|branch| {
            (
                branch.name.clone(),
                counted(branch.commits, "commit", "commits"),
            )
        })
        .collect();
    let mut empty = true;
    for (title, rows, total) in [
        ("Unpushed branches", &branches, branches.len() as u64),
        (
            "Ignored files, only on this machine",
            &sized(&names.ignored.items),
            names.ignored.total,
        ),
        (
            "Folders that tools rebuild",
            &sized(&names.caches),
            names.caches.len() as u64,
        ),
    ] {
        if total == 0 {
            continue;
        }
        empty = false;
        page.heading(title);
        let shown: Vec<Vec<Cell>> = rows
            .iter()
            .take(NAMES)
            .map(|(name, size)| vec![cell(name), cell(size).quiet()])
            .collect();
        page.table(
            2,
            &[column("").gives_way_to(12).keeps_end(), column("").right()],
            &shown,
        );
        let left_out = total.saturating_sub(shown.len() as u64);
        if left_out > 0 {
            page.line(
                2,
                &[cell(format!(
                    "and {} more{}",
                    count(left_out),
                    if rows.len() > shown.len() {
                        ", which --json lists"
                    } else {
                        ""
                    }
                ))
                .quiet()],
            );
        }
    }
    if empty {
        page.say(Tone::Plain, "There's nothing to name.");
    }
    Some(())
}

pub fn question(current: &Value, change: &Value) -> Option<String> {
    let copies: Vec<Value> = read(current)?;
    let copy = copies
        .iter()
        .find(|copy| copy["machineId"] == change["machineId"] && copy["path"] == change["path"])?;
    Some(format!(
        "Check what only {} on {} holds? It changes no working files.",
        one_line(copy["path"].as_str()?),
        one_line(copy["machine"].as_str()?)
    ))
}
