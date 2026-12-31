use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bytes, counted, duration, memory, percent};
use super::machines::{NetworkSpeed, speed};
use super::{
    agent_updates, cleanup, disk_use, folders, inspections, machine_removal, place_name, read,
    repo_name, t3_sync, tidy, typed, when,
};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

fn about(area: &str) -> &'static str {
    match area {
        "fetch" => "Update what each copy knows about its remote",
        "pull" => "Bring copies up to date with their remote",
        "clone" => "Clone an existing repo or one from GitHub",
        "fast-forward" => "Update a parked branch",
        "switch" => "Change a copy's branch",
        "stash" => "Put a copy's changes aside",
        "discard" => "Ask to throw away a copy's changes",
        "library-item" => "Ask to permanently delete a Library item",
        "delete-project" => "Ask to permanently delete a project",
        "delete-record" => "Ask to permanently delete a problem",
        "delete-session" => "Ask to permanently delete a session and its copies",
        "library-version" => "Ask to permanently delete one version of a Library item",
        "requests" => "What you were asked to approve, and what you decided",
        "rescan" => "Look for repos and changes again",
        "inspect" => "Check what only one copy of a repo holds",
        "inspection" => "What an inspection found",
        "inspection-files" => "The names and sizes an inspection found",
        "disk-use" => "Measure what fills a machine's main disk",
        "clear-build-files" => "Ask to clear build files and keep the code",
        "disk-use-copies" => "Every measured copy, largest first",
        "update-agent" => "Update FleetFrog on your machines",
        "folders" => "Where FleetFrog looks for repos on a machine",
        "archive" => "Move a copy to its machine's Archive folder",
        "unarchive" => "Move an archived copy back",
        "share-archive" => "Save an inspected copy to the shared archive",
        "delete-archive" => "Ask to delete saved copies from the shared archive",
        "restore-archive" => "Restore a shared copy on a machine",
        "trash" => "Move a copy you inspected to the Trash",
        "delete-copy" => "Ask to delete a copy you inspected for good",
        "delete-branches" => "Move local branches to the Trash",
        "drop-stashes" => "Move stashes to the Trash",
        "remove-worktree" => "Delete a linked worktree you inspected",
        "restore" => "Put something back from the Trash",
        "empty-trash" => "Ask to delete things in the Trash for good",
        "forget" => "Take a copy that can't be read off the list",
        "remove-machine" => "Ask to remove a machine from FleetFrog",
        "sync-to-t3-code" => "Ask to make T3 Code's projects match FleetFrog's",
        "live" => "A machine's CPU, memory and network now",
        "hour" => "Its readings from the last hour",
        "day" => "Its readings from the last day",
        "week" => "Its readings from the last week",
        "disks" => "How its disks filled up over the last week",
        "activity" => "Audit log",
        "batch" => "How one action went on each machine",
        _ => "",
    }
}

pub fn machine<'a>(input: &'a Value, id: &'a str) -> &'a str {
    input["machineNames"][id].as_str().unwrap_or(id)
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let area = typed(input, "area");
    let current = &answer["current"];
    if area.is_empty() {
        let areas: Vec<String> = read(&answer["areas"])?;
        let rows: Vec<Vec<Cell>> = areas
            .iter()
            .map(|area| vec![cell(area).strong(), cell(about(area))])
            .collect();
        page.table(0, &[column(""), column("").shrinks_to(20)], &rows);
        page.hint(
            "Look before you act, such as with",
            "fleetfrog actions pull --target all",
        );
        page.hint(
            "Then start it with",
            "fleetfrog actions run pull --target all",
        );
        return Some(());
    }
    if input["target"].is_string() {
        return match area {
            "fetch" | "pull" | "fast-forward" | "switch" | "stash" | "discard" => copies(
                page,
                current,
                area,
                input,
                answer["reviewedMachine"].as_str(),
            ),
            "library-item" => library_item(page, current),
            "delete-project" => delete_project(page, current),
            "delete-record" => delete_record(page, current),
            "delete-session" => delete_session(page, current),
            "library-version" => library_version(page, current),
            "requests" => requests(page, current),
            "clone" => clone(page, current, input),
            "rescan" => rescan(page, current),
            "inspect" => inspections::copies(page, current, input),
            "inspection" => inspections::counts(page, answer, input),
            "inspection-files" => inspections::names(page, current, input),
            "disk-use" => disk_use::show(page, current),
            "disk-use-copies" => disk_use::copies(page, current, input),
            "update-agent" => agent_updates::list(page, current, input),
            "folders" => folders::list(page, current),
            "share-archive" | "restore-archive" => cleanup::shared(page, current, None).map(|_| ()),
            "delete-archive" => cleanup::archive_deletion(page, current, None).map(|_| ()),
            "archive" | "unarchive" => cleanup::places(page, current, area, input),
            "clear-build-files" => cleanup::build_files(page, current, input),
            "trash" => cleanup::trash(page, current, input),
            "delete-copy" => cleanup::delete_copy(page, current, input),
            "delete-branches" | "drop-stashes" => tidy::list(page, current, area, input),
            "remove-worktree" => tidy::worktree(page, current, input),
            "restore" => cleanup::trashed(page, current, input),
            "empty-trash" => cleanup::deletable(page, current, input),
            "forget" => cleanup::forgettable(page, current),
            "remove-machine" => machine_removal::show(page, current),
            "live" => live(page, answer),
            "hour" | "day" | "week" => readings(page, current),
            "disks" => disks(page, current),
            "batch" => batch(page, current),
            _ => None,
        };
    }
    match area {
        "share-archive" | "restore-archive" | "delete-archive" => {
            cleanup::shared(page, current, None).map(|_| ())
        }
        "activity" => activity(page, current),
        "requests" => requests(page, current),
        "sync-to-t3-code" => t3_sync::show(page, current),
        "fetch" | "pull" | "clone" | "fast-forward" | "switch" | "stash" | "discard"
        | "inspect" | "archive" | "unarchive" | "delete-branches" | "drop-stashes" | "restore"
        | "empty-trash" => {
            #[derive(Deserialize)]
            struct Repo {
                label: String,
            }
            let repos: Vec<Repo> = read(current)?;
            let Some(first) = repos.first() else {
                page.title(match area {
                    "clone" => "To clone from GitHub, use --target github:owner/repo.",
                    "unarchive" => "Nothing is archived.",
                    "restore" | "empty-trash" => "The Trash is empty.",
                    _ => "No repos found.",
                });
                return Some(());
            };
            page.title(match area {
                "fetch" | "pull" | "archive" | "unarchive" | "delete-branches" | "drop-stashes"
                | "restore" | "empty-trash" => "Choose a repo, a machine or all.",
                "clone" => "Choose a repo or all, or use --target github:owner/repo.",
                _ => "Choose a repo.",
            });
            for repo in &repos {
                page.line(2, &[cell(&repo.label)]);
            }
            page.hint(
                match area {
                    "restore" | "empty-trash" => "See what's in the Trash from one with",
                    "delete-branches" => "Look at its branches with",
                    "drop-stashes" => "Look at its stashes with",
                    _ => "Look at its copies with",
                },
                format!(
                    "fleetfrog actions {area} --target {}",
                    shell_word(&first.label)
                ),
            );
            Some(())
        }
        _ => {
            #[derive(Deserialize)]
            struct Machine {
                name: String,
                online: bool,
            }
            let machines: Vec<Machine> = read(current)?;
            let first = machines.first()?;
            page.title(if area == "update-agent" {
                "Choose a machine or all."
            } else {
                "Choose a machine."
            });
            for machine in &machines {
                page.line(
                    2,
                    &[
                        cell(&machine.name),
                        cell(if machine.online { "" } else { "offline" }).tone(Tone::Bad),
                    ],
                );
            }
            page.hint(
                "Look at one with",
                format!(
                    "fleetfrog actions {area} --target {}",
                    shell_word(&first.name)
                ),
            );
            Some(())
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Copy {
    machine_id: String,
    path: String,
    repository_key: String,
    blocked: Option<Value>,
    head: Option<Head>,
    changes: Option<Changes>,
    branches: Option<Vec<Branch>>,
    #[serde(default)]
    untracked_replacements: Vec<String>,
}

#[derive(Deserialize)]
struct Head {
    name: Option<String>,
    upstream: Option<Upstream>,
}

#[derive(Deserialize)]
struct Upstream {
    ahead: u64,
    behind: u64,
    #[serde(default)]
    gone: bool,
}

impl Copy {
    fn repo(&self) -> &str {
        place_name(&self.repository_key, &self.path)
    }

    fn branch(&self) -> &str {
        self.head
            .as_ref()
            .and_then(|head| head.name.as_deref())
            .unwrap_or("no branch")
    }

    fn is_up_to_date(&self) -> bool {
        self.head
            .as_ref()
            .and_then(|head| head.upstream.as_ref())
            .is_some_and(|upstream| !upstream.gone && upstream.ahead + upstream.behind == 0)
    }
}

#[derive(Deserialize)]
struct Changes {
    changed: Vec<Value>,
    untracked: Vec<Value>,
}

#[derive(Deserialize)]
struct Branch {
    name: String,
}

pub fn copies_table(page: &mut Page, current: &Value, area: &str, input: &Value) -> Option<u64> {
    let mut copies: Vec<Copy> = read(current)?;
    let ready = copies.iter().filter(|copy| copy.blocked.is_none()).count() as u64;
    let one_repo = copies
        .iter()
        .all(|copy| copy.repository_key == copies[0].repository_key);
    let everything = copies.len();
    if !one_repo {
        copies.retain(|copy| copy.blocked.is_some() || !copy.is_up_to_date());
        copies.sort_by_key(|copy| copy.blocked.is_some());
    }
    let left_out = (everything - copies.len()) as u64;
    let rows: Vec<Vec<Cell>> = copies
        .iter()
        .map(|copy| {
            let upstream = copy.head.as_ref().and_then(|head| head.upstream.as_ref());
            let state = match (area, &copy.changes, &copy.branches) {
                ("stash" | "discard", Some(changes), _) => {
                    let files = changes.changed.len() + changes.untracked.len();
                    if files == 0 {
                        "no changes".into()
                    } else {
                        counted(files as u64, "changed file", "changed files")
                    }
                }
                ("switch" | "fast-forward", _, Some(branches)) => {
                    let current = copy.head.as_ref().and_then(|head| head.name.as_deref());
                    let others: Vec<_> = branches
                        .iter()
                        .map(|branch| branch.name.as_str())
                        .filter(|name| Some(*name) != current)
                        .collect();
                    if others.is_empty() {
                        "no other branches".into()
                    } else {
                        let names = others.join(", ");
                        if area == "switch" && copy.changes.is_some() {
                            format!("{names} (stash-changes=true)")
                        } else {
                            names
                        }
                    }
                }
                _ => match upstream {
                    None => "no remote branch".into(),
                    Some(upstream) if upstream.gone => "remote branch deleted".into(),
                    Some(Upstream { ahead, behind, .. }) => {
                        let parts: Vec<_> = [(behind, "to pull"), (ahead, "to push")]
                            .into_iter()
                            .filter(|(value, _)| **value > 0)
                            .map(|(value, name)| format!("{value} {name}"))
                            .collect();
                        if parts.is_empty() {
                            "up to date".into()
                        } else {
                            parts.join(", ")
                        }
                    }
                },
            };
            if !one_repo {
                return vec![
                    cell(copy.repo()).strong(),
                    cell(machine(input, &copy.machine_id)),
                    cell(copy.branch()),
                    match &copy.blocked {
                        Some(reason) => cell(detail(reason)).tone(Tone::Warning),
                        None => cell(state),
                    },
                ];
            }
            vec![
                cell(machine(input, &copy.machine_id)).strong(),
                cell(copy.branch()),
                cell(state),
                cell(match &copy.blocked {
                    Some(Value::String(_)) => "can't run".into(),
                    Some(reason) => format!("can't run: {}", detail(reason)),
                    None => String::new(),
                })
                .tone(Tone::Warning),
                cell(&copy.path).quiet(),
            ]
        })
        .collect();
    let mut columns = vec![
        column("MACHINE").shrinks_to(10),
        column("BRANCH").shrinks_to(12),
        column(match area {
            "switch" => "OTHER BRANCHES",
            "fast-forward" => "READY BRANCHES",
            "stash" | "discard" => "CHANGES",
            _ => "STATE",
        })
        .shrinks_to(14),
    ];
    if one_repo {
        columns.extend([
            column("").shrinks_to(12),
            column("FOLDER").shrinks_to(14).keeps_end().optional(),
        ]);
    } else {
        columns.insert(0, column("REPO").shrinks_to(14));
    }
    let (can, cannot) = rows.split_at(if one_repo {
        rows.len()
    } else {
        copies.partition_point(|copy| copy.blocked.is_none())
    });
    if !can.is_empty() {
        page.table(0, &columns, can);
    }
    if !cannot.is_empty() {
        page.heading(format!("Can't {area}"));
        columns.pop();
        columns.push(column("WHY").shrinks_to(14));
        page.table(0, &columns, cannot);
    }
    for copy in &copies {
        if !copy.untracked_replacements.is_empty() {
            page.prose(
                0,
                Tone::Warning,
                &format!(
                    "Git will also stash and replace these untracked files in {} on {}.",
                    one_line(&copy.path),
                    one_line(machine(input, &copy.machine_id))
                ),
                None,
            );
            for path in &copy.untracked_replacements {
                page.prose(2, Tone::Plain, &one_line(path), None);
            }
        }
    }
    let mut reasons: Vec<&str> = Vec::new();
    for reason in copies
        .iter()
        .filter_map(|copy| copy.blocked.as_ref()?.as_str())
    {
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
    if left_out > 0 {
        page.note(format!(
            "{} up to date when last checked.",
            match copies.len() {
                0 => counted(left_out, "copy was", "copies were"),
                _ => counted(left_out, "other copy was", "other copies were"),
            }
        ));
    }
    Some(ready)
}

fn copies(
    page: &mut Page,
    current: &Value,
    area: &str,
    input: &Value,
    reviewed_machine: Option<&str>,
) -> Option<()> {
    if reviewed_machine.is_some() && current.as_array().is_some_and(Vec::is_empty) {
        page.title("No copies of this repo on that machine.");
        return Some(());
    }
    let target = shell_word(typed(input, "target"));
    let ready = copies_table(page, current, area, input)?;
    if ready == 0 {
        return Some(());
    }
    let (words, copy) = match area {
        "fetch" => ("Start it with", ""),
        "fast-forward" => (
            "Fast-forward with",
            " machine-id=<machine> path=<folder> branch=<branch>",
        ),
        "switch" => (
            "Switch one with",
            " machine-id=<machine> path=<folder> branch=<branch>",
        ),
        "discard" => (
            "Ask to discard one with",
            " machine-id=<machine> path=<folder>",
        ),
        "stash" => ("Stash one with", " machine-id=<machine> path=<folder>"),
        _ => ("Pull them with", ""),
    };
    let machine = reviewed_machine
        .map(|id| format!(" machine-id={}", shell_word(id)))
        .unwrap_or_default();
    page.hint(
        words,
        format!("fleetfrog actions run {area} --target {target}{copy}{machine}"),
    );
    if area == "discard" {
        page.note("Nothing changes until you approve it.");
    }
    Some(())
}

fn clone(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    #[derive(Deserialize)]
    struct Clone {
        repositories: Vec<Repository>,
        machines: Vec<Machine>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Repository {
        repository_key: String,
        name: String,
        blocked: Option<String>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Machine {
        machine_id: String,
        name: String,
        blocked: Option<String>,
        roots: Vec<Root>,
    }
    #[derive(Deserialize)]
    struct Root {
        path: String,
        status: Option<String>,
    }
    impl Root {
        fn is_usable(&self) -> bool {
            !matches!(
                self.status.as_deref(),
                Some("Missing" | "NotFolder" | "Unavailable")
            )
        }
    }
    let Clone {
        repositories,
        machines,
    } = read(current)?;
    page.title(match typed(input, "target") {
        "all" => "Where your repos can go".into(),
        repo => format!("Where {repo} can go"),
    });
    let rows: Vec<Vec<Cell>> = machines
        .iter()
        .map(|machine| {
            let folders: Vec<_> = machine
                .roots
                .iter()
                .map(|root| root.path.as_str())
                .collect();
            vec![
                cell(&machine.name).strong(),
                match &machine.blocked {
                    Some(reason) => cell(reason).tone(Tone::Warning),
                    None if folders.is_empty() => cell("no repo folders").quiet(),
                    None => cell(folders.join(", ")),
                },
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("MACHINE").shrinks_to(10),
            column("REPO FOLDERS").shrinks_to(20),
        ],
        &rows,
    );
    if repositories.iter().any(|repo| repo.blocked.is_some()) {
        page.gap();
    }
    for repository in &repositories {
        if let Some(reason) = &repository.blocked {
            page.prose(
                0,
                Tone::Warning,
                &one_line(&format!("Can't clone {}. {reason}", repository.name)),
                None,
            );
        }
    }
    let ready = machines
        .iter()
        .filter(|machine| machine.blocked.is_none())
        .find_map(|machine| Some((machine, machine.roots.iter().find(|root| root.is_usable())?)));
    if let Some((machine, root)) = ready
        && let Some(repository) = repositories.iter().find(|repo| repo.blocked.is_none())
    {
        let clones = serde_json::json!({"clones": [{
            "repositoryKey": repository.repository_key,
            "machineId": machine.machine_id,
            "destination": format!("{}/<new folder>", root.path.trim_end_matches('/')),
        }]});
        page.note("Clone from the dashboard, under Repos.");
        page.hint(
            &format!("Or name a new folder on {} in", one_line(&machine.name)),
            format!(
                "fleetfrog actions run clone --target {} --input {}",
                shell_word(typed(input, "target")),
                shell_word(&clones.to_string())
            ),
        );
    }
    Some(())
}

pub fn library_question(current: &Value) -> Option<String> {
    let active = current["versions"].as_array()?.len() as u64;
    let versions = current["versionCount"].as_u64().unwrap_or(active);
    let place = if current["trashedAt"].is_string() {
        " in the Trash".to_owned()
    } else if versions > active {
        format!(", {} in the Trash", versions - active)
    } else {
        String::new()
    };
    Some(format!(
        "{}, {}{place}",
        one_line(current["title"].as_str()?),
        counted(versions, "version", "versions")
    ))
}

const ASKS: &str = "Nothing is deleted until you approve it.";

fn library_item(page: &mut Page, current: &Value) -> Option<()> {
    page.title(library_question(current)?);
    let item = shell_word(current["item"].as_str()?);
    page.hint(
        "Ask to delete it for good with",
        format!("fleetfrog actions run library-item --target {item}"),
    );
    page.note("This request needs your approval.");
    if !current["trashedAt"].is_string() {
        page.hint(
            "Put it aside instead with",
            format!("fleetfrog library archive {item}"),
        );
    }
    Some(())
}

fn version_details(entry: &Value) -> String {
    let mut parts = Vec::new();
    if let Some(kind) = entry["kind"].as_str().filter(|kind| !kind.is_empty()) {
        parts.push(one_line(kind));
    }
    if let Some(file) = entry["file"].as_str().filter(|file| !file.is_empty()) {
        parts.push(one_line(file));
    }
    if let Some(files) = entry["files"].as_u64().filter(|files| *files > 0) {
        parts.push(counted(files, "file", "files"));
    }
    if let Some(size) = entry["size"].as_f64() {
        parts.push(bytes(size));
    }
    parts.join(", ")
}

fn delete_project(page: &mut Page, current: &Value) -> Option<()> {
    let id = current["projectId"].as_str()?;
    let problems = current["openProblems"].as_u64()?;
    let links = current["links"].as_u64()?;
    page.title(one_line(current["name"].as_str()?));
    page.facts(
        0,
        &[
            &counted(problems, "open problem", "open problems"),
            &counted(links, "link", "links"),
        ],
        None,
    );
    page.hint(
        "Ask to delete it for good with",
        format!(
            "fleetfrog actions run delete-project --target {}",
            shell_word(id)
        ),
    );
    page.note(ASKS);
    page.note("Files, Library items and sessions stay.");
    Some(())
}

pub fn delete_project_question(current: &Value) -> Option<String> {
    let name = one_line(current["name"].as_str()?);
    let problems = current["openProblems"].as_u64()?;
    let links = current["links"].as_u64()?;
    Some(format!(
        "Ask to permanently delete the project {name}? It has {} and {}. Files, Library items and sessions stay. {ASKS}",
        counted(problems, "open problem", "open problems"),
        counted(links, "link", "links"),
    ))
}

fn delete_record(page: &mut Page, current: &Value) -> Option<()> {
    let id = current["recordId"].as_str()?;
    let title = one_line(current["title"].as_str()?);
    let project = one_line(current["project"].as_str()?);
    let reports = current["reports"].as_u64().unwrap_or(0);
    let place = format!("Problem in {project}");
    let report = if reports > 0 {
        counted(reports, "report", "reports")
    } else {
        String::new()
    };
    page.title(title);
    page.facts(0, &[&place, &report], None);
    page.hint(
        "Ask to delete it for good with",
        format!(
            "fleetfrog actions run delete-record --target {}",
            shell_word(id)
        ),
    );
    page.note(ASKS);
    page.note("Deleting a problem deletes all its reports and updates.");
    Some(())
}

pub fn delete_record_question(current: &Value) -> Option<String> {
    let title = one_line(current["title"].as_str()?);
    let project = one_line(current["project"].as_str()?);
    let reports = current["reports"].as_u64().unwrap_or(0);
    let reports = if reports > 0 {
        format!(
            " It has {}. Deleting a problem deletes all its reports and updates.",
            counted(reports, "report", "reports")
        )
    } else {
        String::new()
    };
    Some(format!(
        "Ask to permanently delete the problem {title} from {project}?{reports} {ASKS}"
    ))
}

fn delete_session(page: &mut Page, current: &Value) -> Option<()> {
    let id = current["session"].as_str()?;
    let started = current["startedAt"]
        .as_str()
        .and_then(Utc::parse)
        .map(|at| format!("started {}", page.screen.when(at)))
        .unwrap_or_else(|| "start time unknown".into());
    let copies = current["copies"].as_u64()?;
    let subagents = current["subagents"].as_u64()?;
    let copies = if copies > 0 {
        counted(copies, "other copy", "other copies")
    } else {
        "no other copies".into()
    };
    let subagents = if subagents > 0 {
        counted(subagents, "subagent", "subagents")
    } else {
        "no subagents".into()
    };
    page.title(format!("Session {}", one_line(id)));
    page.facts(0, &[&started, &copies, &subagents], None);
    page.hint(
        "Ask to delete it for good with",
        format!(
            "fleetfrog actions run delete-session --target {}",
            shell_word(id)
        ),
    );
    page.note(ASKS);
    page.note("Collection stops even if work continues.");
    Some(())
}

pub fn delete_session_question(current: &Value) -> Option<String> {
    let id = one_line(current["session"].as_str()?);
    let copies = current["copies"].as_u64()?;
    let subagents = current["subagents"].as_u64()?;
    let extra = match (copies, subagents) {
        (0, 0) => "It has no other copies or subagents.".to_owned(),
        (0, subagents) => format!("It has {}.", counted(subagents, "subagent", "subagents")),
        (copies, 0) => format!("It has {}.", counted(copies, "other copy", "other copies")),
        (copies, subagents) => format!(
            "It has {} and {}.",
            counted(copies, "other copy", "other copies"),
            counted(subagents, "subagent", "subagents")
        ),
    };
    Some(format!(
        "Ask to permanently delete the session {id}? {extra} Collection stops even if work continues. {ASKS}"
    ))
}

fn trashed_versions(current: &Value) -> &[Value] {
    current["trashedVersions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn library_version(page: &mut Page, current: &Value) -> Option<()> {
    let versions = current["versions"].as_array()?;
    page.title(library_question(current)?);

    page.gap();
    let rows: Vec<Vec<Cell>> = versions
        .iter()
        .map(|entry| {
            vec![
                cell(entry["version"].as_u64().unwrap_or_default().to_string()).strong(),
                cell(entry["kind"].as_str().unwrap_or_default()).quiet(),
                cell(entry["file"].as_str().unwrap_or_default()),
                cell(
                    entry["files"]
                        .as_u64()
                        .filter(|files| *files > 1)
                        .map(|files| files.to_string())
                        .unwrap_or_default(),
                ),
                cell(entry["size"].as_f64().map(bytes).unwrap_or_default()),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("VERSION").right(),
            column("KIND").optional(),
            column("FILE").shrinks_to(14).keeps_end(),
            column("FILES").right().optional(),
            column("SIZE").right(),
        ],
        &rows,
    );
    let item = shell_word(current["item"].as_str()?);
    let trashed = trashed_versions(current);
    for entry in trashed {
        page.note(format!(
            "Version {} is in the Trash.",
            entry["version"].as_u64()?
        ));
    }
    let choices = if versions.len() < 2 {
        trashed
    } else {
        versions
    };
    let version = choices.first()?["version"].as_u64()?;
    page.hint(
        "Ask to delete one version for good with",
        format!("fleetfrog actions run library-version --target {item} version={version}"),
    );
    if trashed.is_empty() {
        page.note(ASKS);
        page.note("This skips the Trash, so it can't be put back.");
    } else {
        page.note("This request needs your approval. Deletion can’t be undone.");
    }
    Some(())
}

pub fn library_version_question(current: &Value, change: &Value) -> Option<String> {
    let title = one_line(current["title"].as_str()?);
    let version = change["version"].as_u64()?;
    if trashed_versions(current)
        .iter()
        .any(|entry| entry["version"] == version)
    {
        return Some(format!(
            "Ask to permanently delete version {version} of {title} in the Trash? Early deletion needs your approval."
        ));
    }
    let details = current["versions"]
        .as_array()?
        .iter()
        .find(|entry| entry["version"].as_u64() == Some(version))
        .map(version_details)
        .unwrap_or_default();
    let subject = if details.is_empty() {
        format!("version {version} of {title}")
    } else {
        format!("version {version} of {title} ({details})")
    };
    Some(format!(
        "Ask to permanently delete {subject}? This skips the Trash, so it can't be put back. {ASKS}"
    ))
}

fn requests(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Cleanup {
        deleted: Vec<String>,
        not_deleted: Vec<String>,
        unknown: Vec<String>,
        problem: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct CacheReport {
        before_bytes: f64,
        result: CacheResult,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct CacheResult {
        #[serde(rename = "_tag")]
        tag: String,
        now_bytes: Option<f64>,
        message: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Request {
        request_id: String,
        action: String,
        name: String,
        machine: Option<String>,
        state: String,
        link: Option<String>,
        requested_at: Option<Utc>,
        expires_at: Option<Utc>,
        batch_id: Option<String>,
        cleanup: Option<Cleanup>,
        cache: Option<CacheReport>,
        problem: Option<String>,
    }
    let requests: Vec<Request> = read(current)?;
    if requests.is_empty() {
        page.title("Nothing has needed your approval in the last 7 days.");
        return Some(());
    }
    for request in &requests {
        let action = match request.action.as_str() {
            "CleanPackageCache" => "Clean up the",
            "CleanContainers" => "Delete",
            "UpdateService" => "Change service",
            "Discard" => "Discard changes in",
            "DeleteLibraryItem" | "DeleteLibraryVersion" => "Permanently delete",
            "DeleteProject" => "Permanently delete the project",
            "DeleteRecord" => "Permanently delete the problem",
            "DeleteSession" => "Permanently delete the session",
            "ClearRebuildable" => "Clear",
            "Trash" => "Trash and delete caches",
            "DeleteCopy" => "Delete for good",
            "RemoveWorktree" => "Remove the worktree",
            "EmptyTrash" => "Delete for good from the Trash:",
            "EmptyTrashAutomatically" => "Empty the Trash automatically",
            "RemoveMachine" => "Remove from FleetFrog:",
            "SyncToT3Code" => "Sync to T3 Code:",
            "ChangeSettings" => "",
            other => other,
        };
        let on = request
            .machine
            .as_ref()
            .map(|machine| format!(" on {machine}"))
            .unwrap_or_default();
        let (state, tone) = match request.state.as_str() {
            "Waiting" => (
                "Waiting for you. Nothing has changed yet.".into(),
                Tone::Warning,
            ),
            "Failed" if request.cache.as_ref().is_some_and(|report| report.result.tag == "Skipped") => ("Skipped".into(), Tone::Warning),
            "Failed" if request.action == "SyncToT3Code" => {
                ("Approved, with changes to check".into(), Tone::Warning)
            }
            "Failed" => ("Approved, but it failed".into(), Tone::Bad),
            "Partial" => ("Some items were deleted".into(), Tone::Warning),
            "Unknown" if request.action == "CleanPackageCache" => (
                "Cleanup unconfirmed. Check the cache before trying again.".into(),
                Tone::Warning,
            ),
            "Unknown" => ("Deletion unconfirmed".into(), Tone::Warning),
            "Running" => ("Approved, running".into(), Tone::Warning),
            "Done" => ("Approved and done".into(), Tone::Plain),
            "BackupRequested" => ("Backup requested. Check fleetfrog settings list backups for a new successful upload.".into(),Tone::Warning),
            other => (one_line(other), Tone::Quiet),
        };
        page.title(one_line(
            format!("{action} {}{on}", request.name).trim_start(),
        ));
        page.prose(2, tone, &state, None);
        if let Some(cache) = &request.cache {
            let mut sizes = format!("Before {}", bytes(cache.before_bytes));
            if let Some(now) = cache.result.now_bytes {
                let value = if now == 0.0 {
                    "0 bytes".into()
                } else {
                    bytes(now)
                };
                sizes.push_str(&format!("  Now {value}"));
            }
            page.prose(2, Tone::Plain, &sizes, None);
            if let Some(message) = &cache.result.message {
                page.prose(2, Tone::Warning, &one_line(message), None);
            }
        }
        if let Some(problem) = &request.problem {
            page.prose(2, Tone::Warning, problem, None);
        }
        if let Some(cleanup) = &request.cleanup {
            if let Some(problem) = &cleanup.problem {
                page.prose(2, Tone::Warning, &one_line(problem), None);
            }
            for (label, names) in [
                ("Deleted", &cleanup.deleted),
                ("Unconfirmed:", &cleanup.unknown),
                ("Not deleted:", &cleanup.not_deleted),
            ] {
                if !names.is_empty() {
                    page.prose(
                        2,
                        Tone::Plain,
                        &format!("{label} {}", one_line(&names.join(", "))),
                        None,
                    );
                }
            }
        }
        let waiting = request.state == "Waiting";
        let expires = request
            .expires_at
            .filter(|_| waiting)
            .map(|at| format!("expires {}", page.screen.when(at)))
            .unwrap_or_default();
        page.facts(
            2,
            &[
                &format!("asked {}", when(page, request.requested_at)),
                &expires,
            ],
            Some(request.batch_id.as_ref().unwrap_or(&request.request_id)),
        );
        if let Some(link) = request.link.as_ref().filter(|_| waiting) {
            page.link(2, link);
        }
    }
    if let Some(batch) = requests
        .iter()
        .find_map(|request| request.batch_id.as_ref())
    {
        page.hint(
            "See how an approved one went with",
            format!("fleetfrog actions batch --target {batch}"),
        );
    }
    Some(())
}

fn rescan(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Scan {
        name: String,
        online: bool,
        last_discovery_at: Option<Utc>,
        last_status_at: Option<Utc>,
        blocked: Option<String>,
    }
    let scan: Scan = read(current)?;
    page.title(&scan.name);
    let ago = |at| {
        let when = when(page, at);
        cell(if when.is_empty() { "never" } else { &when })
    };
    let pairs = [
        (
            "Status",
            if scan.online {
                cell("online")
            } else {
                cell("offline").tone(Tone::Bad)
            },
        ),
        ("Looked for repos", ago(scan.last_discovery_at)),
        ("Checked for changes", ago(scan.last_status_at)),
    ];
    page.pairs(2, &pairs);
    if let Some(blocked) = &scan.blocked {
        page.gap();
        page.prose(0, Tone::Warning, blocked, None);
    } else if scan.online {
        page.hint(
            "Look again with",
            format!(
                "fleetfrog actions run rescan --target {}",
                shell_word(&scan.name)
            ),
        );
    }
    Some(())
}

fn live(page: &mut Page, answer: &Value) -> Option<()> {
    if answer["current"].is_null() {
        page.title("No live reading. The machine may be offline.");
        page.hint(
            "See its latest saved readings with",
            "fleetfrog actions hour --target <machine>",
        );
        return Some(());
    }
    #[derive(Deserialize)]
    struct Live {
        usage: Usage,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Usage {
        cpu_used_share: Option<f64>,
        load_average: Option<Vec<f64>>,
        memory_used_bytes: Option<f64>,
        network_speed: Option<NetworkSpeed>,
    }
    let Live { usage } = read(&answer["current"])?;
    let load = usage.load_average.unwrap_or_default();
    let load: Vec<_> = load.iter().map(|value| format!("{value:.1}")).collect();
    page.pairs(
        0,
        &[
            (
                "CPU",
                cell(usage.cpu_used_share.map(percent).unwrap_or_default()),
            ),
            ("Load over 1, 5 and 15 minutes", cell(load.join(", "))),
            (
                "Memory used",
                cell(usage.memory_used_bytes.map(memory).unwrap_or_default()),
            ),
            (
                "Network",
                cell(usage.network_speed.as_ref().map(speed).unwrap_or_default()),
            ),
        ],
    );
    Some(())
}

fn readings(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    struct Readings {
        readings: Vec<Reading>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Reading {
        at: Utc,
        cpu: Option<f64>,
        gpu: Option<f64>,
        cpu_celsius: Option<f64>,
        memory: Option<f64>,
        network: Option<NetworkSpeed>,
    }
    let Readings { readings } = read(current)?;
    let (Some(first), Some(last)) = (readings.first(), readings.last()) else {
        page.title("No readings yet.");
        return Some(());
    };
    type Measure = (&'static str, fn(&Reading) -> Option<f64>, fn(f64) -> String);
    let measures: [Measure; 6] = [
        ("CPU", |reading| reading.cpu, percent),
        ("Memory", |reading| reading.memory, percent),
        ("GPU", |reading| reading.gpu, percent),
        (
            "Temperature",
            |reading| reading.cpu_celsius,
            |celsius| format!("{celsius:.0} °C"),
        ),
        (
            "Download",
            |reading| Some(reading.network.as_ref()?.received_bytes_per_second),
            |rate| format!("{}/s", bytes(rate)),
        ),
        (
            "Upload",
            |reading| Some(reading.network.as_ref()?.sent_bytes_per_second),
            |rate| format!("{}/s", bytes(rate)),
        ),
    ];
    let rows: Vec<Vec<Cell>> = measures
        .iter()
        .filter_map(|(name, value, written)| {
            let values: Vec<f64> = readings.iter().filter_map(value).collect();
            let latest = *values.last()?;
            let lowest = values.iter().copied().fold(f64::INFINITY, f64::min);
            let highest = values.iter().copied().fold(0.0, f64::max);
            let average = values.iter().sum::<f64>() / values.len() as f64;
            Some(vec![
                cell(name),
                cell(written(latest)).strong(),
                cell(written(lowest)),
                cell(written(average)),
                cell(written(highest)),
            ])
        })
        .collect();
    let span = (last.at.millis() - first.at.millis()) as f64;
    page.facts(
        0,
        &[
            &format!("{} readings over {}", readings.len(), duration(span)),
            &format!("last one {}", page.screen.when(last.at)),
        ],
        None,
    );
    page.gap();
    page.table(
        0,
        &[
            column(""),
            column("LATEST").right(),
            column("LOWEST").right().optional(),
            column("AVERAGE").right().optional(),
            column("HIGHEST").right(),
        ],
        &rows,
    );
    page.note("Add --json for every reading.");
    Some(())
}

fn disks(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    struct Disk {
        name: String,
        readings: Vec<Used>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Used {
        at: Utc,
        used_bytes: f64,
    }
    let disks: Vec<Disk> = read(current)?;
    if disks.iter().all(|disk| disk.readings.is_empty()) {
        page.title("No disk readings yet.");
        return Some(());
    }
    let rows: Vec<Vec<Cell>> = disks
        .iter()
        .filter_map(|disk| {
            let first = disk.readings.first()?;
            let last = disk.readings.last()?;
            let change = last.used_bytes - first.used_bytes;
            let change = if change.abs() < 1e6 {
                "no change".into()
            } else if change > 0.0 {
                format!("{} more", bytes(change))
            } else {
                format!("{} less", bytes(-change))
            };
            Some(vec![
                cell(&disk.name),
                cell(bytes(last.used_bytes)).strong(),
                cell(change),
                cell(page.screen.when(first.at)).quiet(),
            ])
        })
        .collect();
    page.table(
        0,
        &[
            column("DISK").shrinks_to(12),
            column("USED").right(),
            column("CHANGE").right(),
            column("SINCE"),
        ],
        &rows,
    );
    page.note("Add --json for every reading.");
    Some(())
}

fn words(tag: &str) -> String {
    let mut text = String::new();
    for ch in tag.chars() {
        if ch.is_ascii_uppercase() && !text.is_empty() {
            text.push(' ');
        }
        text.extend(ch.to_lowercase());
    }
    text
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Batch {
    id: String,
    kind: String,
    scope: Value,
    counts: serde_json::Map<String, Value>,
    machine_names: Vec<String>,
    requested_at: Option<Utc>,
    requested_by: Option<Actor>,
}

#[derive(Deserialize)]
struct Actor {
    name: String,
}

const STATUSES: [(&str, &str, Tone); 8] = [
    ("Running", "running", Tone::Warning),
    ("Queued", "waiting", Tone::Warning),
    ("Failed", "failed", Tone::Bad),
    ("Interrupted", "interrupted", Tone::Bad),
    ("MachineOffline", "offline", Tone::Bad),
    ("Cancelled", "cancelled", Tone::Plain),
    ("Skipped", "skipped", Tone::Plain),
    ("Succeeded", "done", Tone::Plain),
];

impl Batch {
    fn name(&self) -> String {
        let scope = |key: &str| self.scope[key].as_str().unwrap_or_default();
        let on = match self.scope["_tag"].as_str().unwrap_or_default() {
            "Checkout" => format!(" {} on {}", scope("repositoryName"), scope("machineName")),
            "Repository" => format!(" {}", scope("repositoryName")),
            "Group" => format!(" the {} group", scope("groupName")),
            "Machine" => format!(" everything on {}", scope("machineName")),
            _ => " everything".into(),
        };
        format!(
            "{}{on}",
            words(&self.kind).replacen(&words(&self.kind)[..1], &self.kind[..1], 1)
        )
    }

    fn results(&self) -> Vec<Cell> {
        STATUSES
            .iter()
            .filter_map(|(key, name, tone)| {
                let value = self.counts.get(*key)?.as_u64().filter(|n| *n > 0)?;
                Some(cell(format!("{value} {name}")).tone(*tone))
            })
            .collect()
    }
}

fn activity(page: &mut Page, current: &Value) -> Option<()> {
    let entries = current["entries"].as_array()?;
    if current["partial"] == true {
        page.note("Only Git and machine entries are visible. To see the full log, use an admin's client with access to settings, sessions, repos and machines across all projects.");
    }
    if entries.is_empty() {
        page.title("No matching entries.");
        return Some(());
    }
    let mut last = None;
    for entry in entries {
        if entry["_tag"] == "Batch" {
            let batch: Batch = read(&entry["batch"])?;
            let mut line = vec![cell(batch.name()).strong()];
            line.extend(batch.results());
            page.line(0, &line);
            let by = batch
                .requested_by
                .as_ref()
                .map(|by| format!("by {}", by.name));
            page.facts(
                2,
                &[
                    &when(page, batch.requested_at),
                    by.as_deref().unwrap_or_default(),
                    &counted(batch.machine_names.len() as u64, "machine", "machines"),
                ],
                Some(&batch.id),
            );
            last = last.or(Some(batch.id));
        } else {
            let event = &entry["event"];
            let name = event["machineName"]
                .as_str()
                .or_else(|| entry["detail"]["name"].as_str())
                .unwrap_or_default();
            let mut text = words(event["_tag"].as_str()?);
            text[..1].make_ascii_uppercase();
            page.line(0, &[cell(text).strong(), cell(name)]);
            let by = entry["by"]["name"].as_str().map(|by| format!("by {by}"));
            let at = entry["at"].as_str().and_then(Utc::parse);
            page.facts(
                2,
                &[&when(page, at), by.as_deref().unwrap_or_default()],
                None,
            );
        }
    }
    if let Some(next) = current["next"].as_str() {
        page.hint("For older entries, repeat with", format!("--before {next}"));
    }
    if let Some(id) = last {
        page.hint(
            "See how one went with",
            format!("fleetfrog actions batch --target {id}"),
        );
    }
    Some(())
}

pub(crate) fn detail(value: &Value) -> String {
    let amount = |key: &str| value[key].as_u64().filter(|amount| *amount > 0);
    let mut text = match value["_tag"].as_str().unwrap_or_default() {
        "UncommittedChanges" => match amount("files") {
            Some(files) => return counted(files, "uncommitted file", "uncommitted files"),
            None => "uncommitted changes".into(),
        },
        "UnpushedCommits" => match amount("commits") {
            Some(commits) => return counted(commits, "unpushed commit", "unpushed commits"),
            None => "unpushed commits".into(),
        },
        "NoUpstream" => "no remote branch".into(),
        "UpstreamGone" => "remote branch deleted".into(),
        "OperationInProgress" => format!(
            "{} in progress",
            one_line(value["operation"].as_str().unwrap_or("Git operation"))
        ),
        tag => words(tag),
    };
    for (key, one, many) in [("files", "file", "files"), ("commits", "commit", "commits")] {
        if let Some(amount) = amount(key) {
            text.push_str(&format!(", {}", counted(amount, one, many)));
        }
    }
    if let Some(branch) = value["branch"].as_str() {
        text.push_str(&format!(" ({})", one_line(branch)));
    }
    text
}

fn outcome(state: &Value) -> Cell {
    let outcome = &state["outcome"];
    match state["_tag"].as_str().unwrap_or_default() {
        "Queued" => return cell("waiting").tone(Tone::Warning),
        "Running" => return cell("running").tone(Tone::Warning),
        _ => {}
    }
    match outcome["_tag"].as_str().unwrap_or_default() {
        "Succeeded" => cell(detail(&outcome["result"])),
        "Skipped" => cell(format!("skipped: {}", detail(&outcome["reason"]))).tone(Tone::Warning),
        "Failed" => cell("failed, see the dashboard for its output").tone(Tone::Bad),
        other => cell(words(other)).tone(Tone::Bad),
    }
}

fn batch(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Run {
        machine_name: String,
        repository_key: Option<String>,
        path: String,
        state: Value,
        #[serde(default)]
        can_cancel: bool,
    }
    let batch: Batch = read(&current["batch"])?;
    let runs: Vec<Run> = read(&current["runs"])?;
    page.title(batch.name());
    let by = batch
        .requested_by
        .as_ref()
        .map(|by| format!("by {}", by.name));
    page.facts(
        0,
        &[
            &when(page, batch.requested_at),
            by.as_deref().unwrap_or_default(),
        ],
        None,
    );
    page.line(0, &batch.results());
    page.gap();
    let rows: Vec<Vec<Cell>> = runs
        .iter()
        .map(|run| {
            vec![
                cell(&run.machine_name).strong(),
                cell(run.repository_key.as_deref().map_or("", repo_name)),
                outcome(&run.state),
                cell(
                    run.state["outcome"]["result"]["path"]
                        .as_str()
                        .unwrap_or(&run.path),
                )
                .quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("MACHINE").shrinks_to(10),
            column("REPO").shrinks_to(14),
            column("RESULT").shrinks_to(18),
            column("FOLDER").shrinks_to(14).keeps_end().optional(),
        ],
        &rows,
    );
    if let (Some(recovery), [run]) = (current["recovery"].as_str(), runs.as_slice()) {
        page.note(format!(
            "{} on {}. {}",
            one_line(&run.path),
            one_line(&run.machine_name),
            one_line(recovery)
        ));
    }
    if runs.iter().any(|run| run.can_cancel) {
        page.hint(
            "Stop the rest with",
            format!("fleetfrog actions run cancel --target {}", batch.id),
        );
    }
    Some(())
}

pub fn asked(page: &mut Page, answer: &Value) -> Option<()> {
    let request = &answer["result"];
    page.title("Nothing has changed yet. Review and approve it here:");
    page.link(0, request["link"].as_str()?);
    let expires = request["expiresAt"].as_str().and_then(Utc::parse);
    page.note(format!("The link expires {}.", when(page, expires)));
    page.hint(
        "Check what happened with",
        format!(
            "fleetfrog actions requests --target {}",
            request["requestId"].as_str()?
        ),
    );
    Some(())
}

fn skipped_copies(page: &mut Page, answer: &Value) {
    for copy in answer["skipped"].as_array().into_iter().flatten() {
        let path = copy["path"].as_str().unwrap_or_default();
        let reason = copy["reason"].as_str().unwrap_or_default();
        page.prose(0, Tone::Warning, &format!("Skipped {path}: {reason}"), None);
    }
}

pub fn started(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    if answer["skipped"].is_array() && answer["batchId"].is_null() {
        skipped_copies(page, answer);
        return Some(());
    }
    if answer["inspectionId"].is_string() {
        return inspections::counts(page, answer, input);
    }
    let applied = answer["applied"].as_str()?;
    match applied {
        "MeasureDiskUse" => return disk_use::started(page, answer, input),
        "UpdateAgent" => return agent_updates::started(page, answer, input),
        "ChangeFolder" => return folders::changed(page, answer, input),
        "Archive" | "Unarchive" | "Trash" | "Restore" | "ForgetCopy" => {
            return cleanup::started(page, applied, answer, input);
        }
        "DeleteBranches" | "DropStashes" | "RemoveWorktree" => {
            return tidy::started(page, applied, answer, input);
        }
        _ => {}
    }
    if applied == "ApprovalRequested" {
        return asked(page, answer);
    }
    if applied == "Rescan" {
        let target = typed(input, "target");
        page.title(format!("Asked {target} to look for repos and changes."));
        page.hint(
            "Check when it finished with",
            format!("fleetfrog actions rescan --target {}", shell_word(target)),
        );
        return Some(());
    }
    let id = answer["batchId"].as_str()?;
    page.title(match applied {
        "Fetch" => "Started fetching.",
        "Pull" => "Started pulling.",
        "FastForward" => "Started fast-forwarding the branch.",
        "Clone" => "Started cloning.",
        "Switch" => "Started switching the branch.",
        "Stash" => "Started stashing the changes.",
        "Cancel" => "Asked the rest to stop.",
        _ => return None,
    });
    if let Some(left) = answer["result"]["unavailable"]
        .as_array()
        .filter(|left| !left.is_empty())
    {
        page.line(
            0,
            &[cell(format!(
                "Left out {} that can't be read.",
                counted(left.len() as u64, "copy", "copies")
            ))
            .tone(Tone::Warning)],
        );
    }
    skipped_copies(page, answer);
    page.hint(
        "See how it went with",
        format!("fleetfrog actions batch --target {id}"),
    );
    Some(())
}
