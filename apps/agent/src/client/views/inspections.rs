use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bytes, count, counted};
use super::{read, typed};
use serde::Deserialize;
use serde_json::{Value, json};

const NAMES: usize = 20;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Copy {
    machine_id: String,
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
        page.hint(
            "Check what only one copy holds with",
            format!(
                "fleetfrog actions run inspect --target {} {} {}",
                shell_word(typed(input, "target")),
                shell_word(&format!("machine-id={}", copy.machine_id)),
                shell_word(&format!("path={}", copy.path)),
            ),
        );
    }
    Some(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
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
    borrowing_clones: Option<BorrowingClones>,
}

#[derive(Deserialize)]
struct BorrowingClones {
    items: Vec<String>,
    total: u64,
}

#[derive(Deserialize)]
struct Caches {
    total: u64,
    bytes: f64,
}

pub fn place(page: &mut Page, current: &Value) -> Option<()> {
    page.title(format!(
        "{} on {}",
        one_line(current["path"].as_str()?),
        one_line(current["name"].as_str()?)
    ));
    Some(())
}

fn unfinished(page: &mut Page, current: &Value, area: &str, id: &str) -> Option<bool> {
    place(page, current)?;
    match current["state"].as_str()? {
        "Checking" => {
            page.hint(
                "Still checking. Look again with",
                format!("fleetfrog actions {area} --target {id}"),
            );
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
    let has_names = found.unpushed_branches
        + found.unpushed_tags
        + found.unreachable_commits
        + found.stashes
        + found.changed_files
        + found.untracked_files
        + found.ignored
        + found.caches.total
        > 0;
    contents(page, found);
    if has_names {
        page.hint(
            "See the names and sizes with",
            format!("fleetfrog actions inspection-files --target {id}"),
        );
    }
    if current["nothingUnique"].is_boolean() {
        page.hint(
            "Move this copy to the Trash with",
            format!("fleetfrog actions trash --target {id}"),
        );
        page.hint(
            "Or see what deleting it for good loses with",
            format!("fleetfrog actions delete-copy --target {id}"),
        );
    } else {
        page.hint(
            "Remove this worktree with",
            format!("fleetfrog actions remove-worktree --target {id}"),
        );
    }
    Some(())
}

pub fn with_counts(named: &Value) -> Option<Value> {
    let caches = named["caches"].as_array()?;
    let mut counts = named.clone();
    counts["ignored"] = named["ignored"]["total"].clone();
    counts["caches"] = json!({
        "total": caches.len(),
        "bytes": caches.iter().filter_map(|cache| cache["sizeBytes"].as_f64()).sum::<f64>(),
    });
    Some(counts)
}

pub fn contents(page: &mut Page, found: Found) {
    let size = found.size_bytes.map(bytes).unwrap_or_default();
    page.facts(0, &[&size], None);
    let amount = |value: u64, one: &str, many: &str| {
        if value > 0 {
            counted(value, one, many)
        } else {
            String::new()
        }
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
        if found.missing.is_none() {
            page.gap();
            let elsewhere = found.linked_worktrees + found.broken_worktrees;
            page.prose(
                0,
                Tone::Plain,
                if found.nothing_unique && elsewhere == 0 {
                    "Everything here is also on the remote."
                } else {
                    "Found no work that's only in this folder."
                },
                None,
            );
        }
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
        match found.linked_worktrees {
            0 => String::new(),
            1 => "It has a linked worktree, which this didn't check. Inspect that one too.".into(),
            many => format!(
                "It has {many} linked worktrees, which this didn't check. Inspect each one too."
            ),
        },
        match found.submodules {
            0 => String::new(),
            1 => "It has a submodule, which this didn't check.".into(),
            many => format!("It has {many} submodules, which this didn't check."),
        },
        found
            .borrowing_clones
            .map(|clones| {
                let named: Vec<_> = clones.items.iter().take(5).cloned().collect();
                let more = clones.total - named.len() as u64;
                format!(
                    "{} Git history from this copy, and breaks if you move or delete it: {}{}",
                    if clones.total == 1 {
                        "Another clone borrows".into()
                    } else {
                        format!("Each of {} other clones borrows", clones.total)
                    },
                    named.join(", "),
                    if more > 0 {
                        format!(" and {more} more")
                    } else {
                        String::new()
                    }
                )
            })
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
}

pub fn names(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    if unfinished(page, current, "inspection-files", typed(input, "target"))? {
        return Some(());
    }
    if !name_all(page, current)? {
        page.prose(0, Tone::Plain, "There's nothing to name.", None);
    }
    Some(())
}

pub fn name_all(page: &mut Page, current: &Value) -> Option<bool> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Names {
        #[serde(default)]
        unpushed_branches: Vec<Branch>,
        ignored: Ignored,
        caches: Vec<Sized>,
        #[serde(default)]
        names: Listed,
    }
    #[derive(Default, Deserialize)]
    #[serde(rename_all = "camelCase", default)]
    struct Listed {
        changed: Named,
        untracked: Named,
        stashes: Named,
        unpushed_tags: Named,
        commits_on_no_branch: Named,
        deleted_branches: Named,
        dropped_stashes: Named,
    }
    #[derive(Default, Deserialize)]
    struct Named {
        items: Vec<String>,
        total: u64,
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
    let named = |found: &Named| {
        found
            .items
            .iter()
            .map(|name| (name.clone(), String::new()))
            .collect::<Vec<_>>()
    };
    let listed = &names.names;
    let mut empty = true;
    for (title, rows, total) in [
        ("Unpushed branches", &branches, branches.len() as u64),
        (
            "Unpushed commits on no branch",
            &named(&listed.commits_on_no_branch),
            listed.commits_on_no_branch.total,
        ),
        (
            "Changed files",
            &named(&listed.changed),
            listed.changed.total,
        ),
        (
            "Untracked files",
            &named(&listed.untracked),
            listed.untracked.total,
        ),
        ("Stashes", &named(&listed.stashes), listed.stashes.total),
        (
            "Unpushed tags",
            &named(&listed.unpushed_tags),
            listed.unpushed_tags.total,
        ),
        (
            "Branches in the Trash",
            &named(&listed.deleted_branches),
            listed.deleted_branches.total,
        ),
        (
            "Stashes in the Trash",
            &named(&listed.dropped_stashes),
            listed.dropped_stashes.total,
        ),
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
        let listed = (rows.len() - shown.len()) as u64;
        if listed > 0 {
            let more = format!("and {} more, which --json lists", count(listed));
            page.line(2, &[cell(more).quiet()]);
        }
        let unnamed = total.saturating_sub(rows.len() as u64);
        if unnamed > 0 {
            let more = format!("and {} the machine didn't name", count(unnamed));
            page.line(2, &[cell(more).quiet()]);
        }
    }
    Some(!empty)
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
