use super::super::page::{Cell, Page, cell, column, one_line, shell_word, shorten, width};
use super::super::terminal::Tone;
use super::super::values::{count, counted};
use super::{read, repo_name, when};
use crate::time::Utc;
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repositories {
    repositories: Vec<Repository>,
    clean: Option<u64>,
    #[serde(default)]
    unfinished_elsewhere: Vec<String>,
}

#[derive(Deserialize)]
struct Repository {
    key: String,
    label: String,
    copies: Vec<Copy>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Copy {
    pub machine: String,
    path: String,
    branch: Option<String>,
    online: bool,
    #[serde(default)]
    unavailable: bool,
    #[serde(default)]
    archived: bool,
    worktree: Option<Value>,
    observed_at: Option<Utc>,
    state: Option<State>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    ahead: Option<u64>,
    behind: Option<u64>,
    conflicts: u64,
    operation: Option<String>,
    #[serde(default)]
    stashes: u64,
    uncommitted: u64,
    #[serde(default, deserialize_with = "sent")]
    unpushed_branches: Option<Option<u64>>,
    #[serde(default)]
    unpushed_branch_names: Vec<String>,
}

fn sent<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<u64>>, D::Error> {
    Option::deserialize(value).map(Some)
}

pub fn work<'a>(copies: impl IntoIterator<Item = &'a Copy>) -> Vec<String> {
    work_summary(copies, false)
}

fn copy_work(copy: &Copy) -> Vec<String> {
    work_summary([copy], true)
}

fn work_summary<'a>(copies: impl IntoIterator<Item = &'a Copy>, show_names: bool) -> Vec<String> {
    let mut parts = Vec::new();
    let mut totals = [0; 5];
    let mut names = Vec::new();
    let mut unreadable = 0;
    let mut uncounted = false;
    for copy in copies {
        let Some(state) = copy.state.as_ref().filter(|_| !copy.unavailable) else {
            unreadable += 1;
            continue;
        };
        if let Some(operation) = &state.operation {
            parts.push(format!("{} in progress", operation.to_lowercase()));
        }
        let branches = if show_names && !state.unpushed_branch_names.is_empty() {
            names.extend(
                state
                    .unpushed_branch_names
                    .iter()
                    .map(String::as_str)
                    .filter(|name| {
                        state.ahead.unwrap_or(0) == 0 || copy.branch.as_deref() != Some(*name)
                    }),
            );
            0
        } else if state.ahead.unwrap_or(0) == 0 {
            state.unpushed_branches.flatten().unwrap_or(0)
        } else {
            0
        };
        uncounted |= state.ahead.is_none() || matches!(state.unpushed_branches, Some(None));
        for (total, value) in totals.iter_mut().zip([
            state.conflicts,
            state.uncommitted,
            state.ahead.unwrap_or(0),
            branches,
            state.stashes,
        ]) {
            *total += value;
        }
    }
    let [conflicts, uncommitted, ahead, branches, stashes] = totals;
    for (value, one, many) in [
        (conflicts, "conflict", "conflicts"),
        (uncommitted, "uncommitted", "uncommitted"),
        (ahead, "to push", "to push"),
        (branches, "unpushed branch", "unpushed branches"),
        (stashes, "stash", "stashes"),
        (unreadable, "can't be read", "can't be read"),
    ] {
        if value > 0 {
            parts.push(counted(value, one, many));
        }
    }
    if !names.is_empty() {
        parts.push(format!("{} unpushed: {}", names.len(), names.join(", ")));
    }
    if uncounted {
        parts.push("unpushed work unknown".into());
    }
    parts
}

pub fn work_cell(work: &[String]) -> Cell {
    if work.is_empty() {
        return cell("none").quiet();
    }
    let blocked = work
        .iter()
        .any(|part| part.contains("conflict") || part.ends_with("can't be read"));
    cell(work.join(", ")).tone(if blocked { Tone::Bad } else { Tone::Plain })
}

pub fn machines(copies: &[Copy]) -> String {
    let names: BTreeSet<_> = copies.iter().map(|copy| copy.machine.as_str()).collect();
    if names.len() > 2 {
        return counted(names.len() as u64, "machine", "machines");
    }
    names.into_iter().collect::<Vec<_>>().join(", ")
}

fn unfinished_elsewhere(page: &mut Page, machines: &[String]) {
    if !machines.is_empty() {
        page.note(format!(
            "FleetFrog last saw unfinished work on {}.",
            machines.join(", ")
        ));
    }
}

pub fn list(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let Repositories {
        repositories,
        unfinished_elsewhere: elsewhere,
        ..
    } = read(answer)?;
    let Some(first) = repositories.first() else {
        page.title("No repos found.");
        if !elsewhere.is_empty() {
            unfinished_elsewhere(page, &elsewhere);
            return Some(());
        }
        page.note("FleetFrog finds repos in each machine's repo folders.");
        page.hint("Check your machines with", "fleetfrog machines");
        return Some(());
    };
    let rows: Vec<Vec<Cell>> = repositories
        .iter()
        .map(|repo| {
            vec![
                cell(&repo.label).strong(),
                cell(count(repo.copies.len() as u64)),
                work_cell(&work(&repo.copies)),
                cell(machines(&repo.copies)).quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("REPO").shrinks_to(16),
            column("COPIES").right(),
            column("LOCAL WORK").gives_way_to(24),
            column("MACHINES").shrinks_to(12).optional(),
        ],
        &rows,
    );
    unfinished_elsewhere(page, &elsewhere);
    page.note(counted(repositories.len() as u64, "repo", "repos"));
    page.hint(
        "See each copy with",
        format!("fleetfrog repos show {}", shell_word(&first.label)),
    );
    page.hint("See only unfinished work with", "fleetfrog repos local");
    Some(())
}

fn branch(copy: &Copy) -> Cell {
    match &copy.branch {
        Some(branch) => cell(branch),
        None => cell("no branch").quiet(),
    }
}

fn seen(page: &Page, copy: &Copy) -> Cell {
    if copy.online {
        cell("")
    } else {
        cell(format!("offline, seen {}", when(page, copy.observed_at))).tone(Tone::Bad)
    }
}

pub fn show(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let Repositories {
        repositories,
        unfinished_elsewhere: elsewhere,
        ..
    } = read(answer)?;
    for repo in &repositories {
        page.gap();
        page.title(repo_name(&repo.key));
        page.facts(
            0,
            &[&counted(repo.copies.len() as u64, "copy", "copies")],
            None,
        );
        page.gap();
        let rows: Vec<Vec<Cell>> = repo
            .copies
            .iter()
            .map(|copy| {
                let behind = copy
                    .state
                    .as_ref()
                    .and_then(|state| state.behind)
                    .unwrap_or(0);
                vec![
                    cell(&copy.machine).strong(),
                    branch(copy),
                    work_cell(&copy_work(copy)),
                    cell(if behind > 0 {
                        count(behind)
                    } else {
                        String::new()
                    }),
                    cell(match (copy.archived, copy.worktree.is_some()) {
                        (true, _) => "archived",
                        (_, true) => "worktree",
                        _ => "",
                    })
                    .quiet(),
                    seen(page, copy),
                    cell(&copy.path).quiet(),
                ]
            })
            .collect();
        page.table(
            0,
            &[
                column("MACHINE").shrinks_to(10),
                column("BRANCH").shrinks_to(12),
                column("LOCAL WORK").shrinks_to(24),
                column("TO PULL").right(),
                column("KIND"),
                column("STATUS"),
                column("FOLDER").shrinks_to(14).keeps_end().optional(),
            ],
            &rows,
        );
    }
    unfinished_elsewhere(page, &elsewhere);
    Some(())
}

pub fn local(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Repositories {
        repositories,
        clean,
        unfinished_elsewhere: elsewhere,
    } = read(answer)?;
    let clean = clean?;
    let place = if input["machine"].is_string() {
        " on that machine"
    } else {
        ""
    };
    if repositories.is_empty() {
        let repo = input["repo"].is_string();
        let title = if clean == 0 {
            let copies = if repo {
                "copies of this repo"
            } else {
                "repo copies"
            };
            format!("No {copies}{place}.")
        } else {
            let subject = if repo { "This repo" } else { "Everything" };
            format!("{subject}{place} is committed and pushed.")
        };
        page.title(title);
        unfinished_elsewhere(page, &elsewhere);
        page.facts(0, &[&counted(clean, "clean copy", "clean copies")], None);
        return Some(());
    }
    let rows: Vec<Vec<Cell>> = repositories
        .iter()
        .flat_map(|repo| repo.copies.iter().map(move |copy| (repo, copy)))
        .map(|(repo, copy)| {
            vec![
                cell(&repo.label).strong(),
                cell(&copy.machine),
                branch(copy),
                work_cell(&copy_work(copy)),
                seen(page, copy),
                cell(&copy.path).quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("REPO").shrinks_to(12),
            column("MACHINE").shrinks_to(10),
            column("BRANCH").shrinks_to(12),
            column("LOCAL WORK").shrinks_to(24),
            column("STATUS"),
            column("FOLDER").shrinks_to(14).keeps_end().optional(),
        ],
        &rows,
    );
    unfinished_elsewhere(page, &elsewhere);
    page.note(format!(
        "{} with unfinished work, {} clean.",
        counted(rows.len() as u64, "copy", "copies"),
        count(clean)
    ));
    Some(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pulls {
    rows: Vec<Pull>,
    #[serde(default)]
    transferred: Vec<String>,
    total: u64,
    connected: bool,
    failed: bool,
    latest_read_at: Option<Utc>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pull {
    status: Option<String>,
    branch: Option<String>,
    additions: Option<u64>,
    deletions: Option<u64>,
    created_at: Option<Utc>,
    updated_at: Option<Utc>,
    number: u64,
    title: String,
    label: String,
    url: String,
    author: Option<String>,
    draft: bool,
    section: String,
    checks: Option<String>,
    actions: Option<String>,
    reviewers: Option<Reviewers>,
    comments: Option<u64>,
    copies: Vec<PullCopy>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reviewers {
    approved: Vec<String>,
    changes_requested: Vec<String>,
    awaiting_review: Vec<String>,
    partial: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullCopy {
    name: String,
    last_session: Option<PullSession>,
    matches: Option<bool>,
}

#[derive(Deserialize)]
struct PullSession {
    session: String,
    title: Option<String>,
}

fn checks(pull: &Pull) -> Cell {
    if let Some(actions) = pull.actions.as_deref() {
        return match actions {
            "failed" => cell("Actions failed").tone(Tone::Bad),
            "passed" => cell("Actions passed").quiet(),
            "running" => cell("Actions running").tone(Tone::Warning),
            "none" => cell("no Actions runs").quiet(),
            "skipped" => cell("Actions skipped").quiet(),
            "partial" => cell("Actions incomplete").quiet(),
            "needs-access" => cell("Actions needs access").quiet(),
            _ => cell("checks unavailable").quiet(),
        };
    }
    match pull.checks.as_deref() {
        Some("SUCCESS") => cell("checks passed").quiet(),
        Some("FAILURE" | "ERROR") => cell("checks failed").tone(Tone::Bad),
        Some("PENDING" | "EXPECTED") => cell("checks running").tone(Tone::Warning),
        _ => cell(""),
    }
}

pub fn pulls(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let pulls: Pulls = read(answer)?;
    let start = input["page"].as_u64().unwrap_or(0) * 50;
    if !pulls.transferred.is_empty() {
        page.hint(
            &format!(
                "{} changed owners. To see pull requests, check the new clone URL on GitHub, then run in each clone",
                one_line(&pulls.transferred.join(", "))
            ),
            "git remote set-url origin <new-url>",
        );
        page.note(
            "After FleetFrog rescans, use Edit repo in each linked project to select the new GitHub path.",
        );
    }
    if pulls.rows.is_empty() {
        page.title(if !pulls.transferred.is_empty() {
            "No open pull requests to show on this page."
        } else if start > 0 {
            "No more open pull requests."
        } else {
            "No open pull requests."
        });
        if !pulls.connected {
            page.note(
                "FleetFrog reads them from GitHub. Connect it in the dashboard, under Settings › GitHub, or sign in to the GitHub CLI on a machine.",
            );
        }
        return Some(());
    }
    for pull in &pulls.rows {
        page.line(
            2,
            &[
                checks(pull),
                cell(format!("#{}", pull.number)).quiet(),
                cell(&pull.title).strong(),
            ],
        );
        let author = pull.author.as_deref().map(|name| format!("by {name}"));
        let status = match pull.status.as_deref() {
            Some("ready") => "ready to merge".to_owned(),
            Some("unknown") => "open".to_owned(),
            Some("your-review") => "review requested".to_owned(),
            Some(status) => status.replace('-', " "),
            None if pull.draft => "draft".to_owned(),
            None => String::new(),
        };
        let size = pull
            .additions
            .zip(pull.deletions)
            .map(|(added, removed)| format!("+{added} −{removed}"))
            .unwrap_or_default();
        let updated = pull
            .updated_at
            .map(|at| format!("updated {}", page.screen.when(at)))
            .unwrap_or_default();
        let opened = pull
            .created_at
            .map(|at| format!("opened {}", page.screen.when(at)))
            .unwrap_or_default();
        let details = [
            status.as_str(),
            match pull.section.as_str() {
                "review" if pull.status.as_deref() != Some("your-review") => "your review",
                "opened" => "opened by you",
                _ => "",
            },
            &size,
            &pull
                .comments
                .map(|n| counted(n, "comment", "comments"))
                .unwrap_or_default(),
            author.as_deref().unwrap_or_default(),
            &updated,
            &opened,
            pull.branch.as_deref().unwrap_or_default(),
        ]
        .into_iter()
        .filter(|part| !part.is_empty())
        .map(one_line)
        .collect::<Vec<_>>()
        .join(" · ");
        page.prose(4, Tone::Quiet, &details, None);
        page.facts(4, &[&pull.label], Some(&pull.url));
        if let Some(reviewers) = &pull.reviewers {
            if reviewers.partial {
                page.facts(4, &["Partial reviewer list"], None);
            }
            for (names, label) in [
                (&reviewers.approved, "approved"),
                (&reviewers.changes_requested, "requested changes"),
                (&reviewers.awaiting_review, "awaiting review"),
            ] {
                if !names.is_empty() {
                    page.prose(
                        4,
                        Tone::Quiet,
                        &format!(
                            "{} {label} · @{}",
                            names.len(),
                            one_line(&names.join(", @"))
                        ),
                        None,
                    );
                }
            }
        }
        for copy in &pull.copies {
            let mut label = one_line(&copy.name);
            if copy.matches == Some(false) {
                let warning = " · local commit differs";
                label = shorten(&label, page.screen.width.saturating_sub(4 + width(warning)));
                label.push_str(warning);
            }
            let session = copy.last_session.as_ref();
            page.facts(
                4,
                &[
                    &label,
                    session.and_then(|s| s.title.as_deref()).unwrap_or_default(),
                ],
                session.map(|s| s.session.as_str()),
            );
        }
    }
    let owners: BTreeSet<_> = pulls
        .rows
        .iter()
        .filter(|pull| pull.actions.as_deref() == Some("needs-access"))
        .filter_map(|pull| pull.label.split_once('/').map(|(owner, _)| owner))
        .collect();
    for owner in owners {
        page.note(format!(
            "Give the {owner} token read access to Actions in GitHub settings."
        ));
    }
    if pulls.failed {
        page.note("The last check of GitHub failed, so this can be out of date.");
    }
    let end = start + pulls.rows.len() as u64;
    let read_at = when(page, pulls.latest_read_at);
    if end < pulls.total {
        page.hint(
            &format!("{} to {end} of {}. See more with", start + 1, pulls.total),
            format!("--page {}", start / 50 + 1),
        );
    } else {
        page.gap();
        page.facts(
            0,
            &[
                &counted(pulls.total, "pull request", "pull requests"),
                &format!("read {read_at}"),
            ],
            None,
        );
    }
    Some(())
}
