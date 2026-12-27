use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bytes, counted, duration, memory, percent};
use super::machines::{NetworkSpeed, speed};
use super::{read, repo_name, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

fn about(area: &str) -> &'static str {
    match area {
        "fetch" => "Update what each copy knows about its remote",
        "pull" => "Bring copies up to date with their remote",
        "clone" => "Copy a repo to another machine",
        "switch" => "Change a copy's branch",
        "stash" => "Put a copy's changes aside",
        "rescan" => "Look for repos and changes again",
        "live" => "A machine's CPU, memory and network now",
        "hour" => "Its readings from the last hour",
        "day" => "Its readings from the last day",
        "week" => "Its readings from the last week",
        "disks" => "How its disks filled up over the last week",
        "activity" => "What ran recently",
        "batch" => "How one action went on each machine",
        _ => "",
    }
}

fn machine<'a>(input: &'a Value, id: &'a str) -> &'a str {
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
        page.note("Look before you act with fleetfrog actions <name>, such as fleetfrog actions pull --target all. Start one with fleetfrog actions run.");
        return Some(());
    }
    if input["target"].is_string() {
        return match area {
            "fetch" | "pull" | "switch" | "stash" => copies(page, current, area, input),
            "clone" => clone(page, current, input),
            "rescan" => rescan(page, current),
            "live" => live(page, answer),
            "hour" | "day" | "week" => readings(page, current),
            "disks" => disks(page, current),
            "batch" => batch(page, current),
            _ => None,
        };
    }
    match area {
        "activity" => activity(page, current),
        "fetch" | "pull" | "clone" | "switch" | "stash" => {
            #[derive(Deserialize)]
            struct Repo {
                label: String,
            }
            let repos: Vec<Repo> = read(current)?;
            let first = repos.first()?;
            page.title(match area {
                "fetch" | "pull" => "Choose a repo, a machine or all.",
                "clone" => "Choose a repo or all.",
                _ => "Choose a repo.",
            });
            for repo in &repos {
                page.line(2, &[cell(&repo.label)]);
            }
            page.note(format!(
                "Look at its copies with fleetfrog actions {area} --target {}.",
                shell_word(&first.label)
            ));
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
            page.title("Choose a machine.");
            for machine in &machines {
                page.line(
                    2,
                    &[
                        cell(&machine.name),
                        cell(if machine.online { "" } else { "offline" }).tone(Tone::Bad),
                    ],
                );
            }
            page.note(format!(
                "For example, fleetfrog actions {area} --target {}.",
                shell_word(&first.name)
            ));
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
    blocked: Option<String>,
    head: Option<Head>,
    changes: Option<Changes>,
    branches: Option<Vec<Branch>>,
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
    let copies: Vec<Copy> = read(current)?;
    let one_repo = copies
        .iter()
        .all(|copy| copy.repository_key == copies[0].repository_key);
    let rows: Vec<Vec<Cell>> = copies
        .iter()
        .map(|copy| {
            let upstream = copy.head.as_ref().and_then(|head| head.upstream.as_ref());
            let state = match (area, &copy.changes, &copy.branches) {
                ("stash", Some(changes), _) => {
                    let files = changes.changed.len() + changes.untracked.len();
                    if files == 0 {
                        "nothing to stash".into()
                    } else {
                        counted(files as u64, "changed file", "changed files")
                    }
                }
                ("switch", _, Some(branches)) => {
                    let current = copy.head.as_ref().and_then(|head| head.name.as_deref());
                    let others: Vec<_> = branches
                        .iter()
                        .map(|branch| branch.name.as_str())
                        .filter(|name| Some(*name) != current)
                        .collect();
                    if others.is_empty() {
                        "no other branches".into()
                    } else {
                        others.join(", ")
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
            vec![
                cell(if one_repo {
                    ""
                } else {
                    repo_name(&copy.repository_key)
                })
                .strong(),
                cell(machine(input, &copy.machine_id)).strong(),
                cell(
                    copy.head
                        .as_ref()
                        .and_then(|head| head.name.as_deref())
                        .unwrap_or("no branch"),
                ),
                cell(state),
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
            column("REPO").shrinks_to(14),
            column("MACHINE").shrinks_to(10),
            column("BRANCH").shrinks_to(12),
            column(match area {
                "switch" => "OTHER BRANCHES",
                "stash" => "CHANGES",
                _ => "STATE",
            })
            .shrinks_to(14),
            column(""),
            column("FOLDER").shrinks_to(14).optional(),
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
    Some(copies.iter().filter(|copy| copy.blocked.is_none()).count() as u64)
}

fn copies(page: &mut Page, current: &Value, area: &str, input: &Value) -> Option<()> {
    let target = shell_word(typed(input, "target"));
    let ready = copies_table(page, current, area, input)?;
    if ready == 0 {
        return Some(());
    }
    page.note(match area {
        "fetch" => format!("Start it with fleetfrog actions run fetch --target {target}."),
        "switch" => format!("Switch one with fleetfrog actions run switch --target {target} machine-id=<machine> path=<folder> branch=<branch>."),
        "stash" => format!("Stash one with fleetfrog actions run stash --target {target} machine-id=<machine> path=<folder>."),
        _ => "Pull from the dashboard, under Repos, or list the copies as JSON with --input. fleetfrog actions run --help shows how.".into(),
    });
    Some(())
}

fn clone(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    #[derive(Deserialize)]
    struct Clone {
        machines: Vec<Machine>,
    }
    #[derive(Deserialize)]
    struct Machine {
        name: String,
        blocked: Option<String>,
        roots: Vec<Root>,
    }
    #[derive(Deserialize)]
    struct Root {
        path: String,
    }
    let Clone { machines } = read(current)?;
    page.title(format!("Where {} can go", typed(input, "target")));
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
    page.note("Clone from the dashboard, under Repos, or give the clones as JSON with --input.");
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
    if scan.online {
        page.note(format!(
            "Look again with fleetfrog actions run rescan --target {}.",
            shell_word(&scan.name)
        ));
    }
    Some(())
}

fn live(page: &mut Page, answer: &Value) -> Option<()> {
    if answer["current"].is_null() {
        page.title("No live reading. The machine may be offline.");
        page.note("See its latest saved readings with fleetfrog actions hour --target <machine>.");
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
            ("Load over 1, 5 and 15 minutes", cell(load.join("  "))),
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
    let measures: [Measure; 5] = [
        ("CPU", |reading| reading.cpu, percent),
        ("Memory", |reading| reading.memory, percent),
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
            column("LOWEST").right(),
            column("AVERAGE").right(),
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
    if entries.is_empty() {
        page.title("Nothing has run yet.");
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
            let name = event["machineName"].as_str().unwrap_or_default();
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
    if let Some(id) = last {
        page.note(format!(
            "See how one went with fleetfrog actions batch --target {id}."
        ));
    }
    Some(())
}

fn outcome(state: &Value) -> Cell {
    let outcome = &state["outcome"];
    match state["_tag"].as_str().unwrap_or_default() {
        "Queued" => return cell("waiting").tone(Tone::Warning),
        "Running" => return cell("running").tone(Tone::Warning),
        _ => {}
    }
    let detail = |value: &Value| {
        let mut text = words(value["_tag"].as_str().unwrap_or_default());
        for (key, name) in [("files", "file"), ("commits", "commit")] {
            if let Some(amount) = value[key].as_u64().filter(|amount| *amount > 0) {
                text.push_str(&format!(", {}", counted(amount, name, &format!("{name}s"))));
            }
        }
        if let Some(branch) = value["branch"].as_str() {
            text.push_str(&format!(" ({})", one_line(branch)));
        }
        text
    };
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
                cell(&run.path).quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("MACHINE").shrinks_to(10),
            column("REPO").shrinks_to(14),
            column("RESULT").shrinks_to(18),
            column("FOLDER").shrinks_to(14).optional(),
        ],
        &rows,
    );
    if runs.iter().any(|run| run.state["_tag"] != "Finished") {
        page.note(format!(
            "Stop the rest with fleetfrog actions run cancel --target {}.",
            batch.id
        ));
    }
    Some(())
}

pub fn started(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let applied = answer["applied"].as_str()?;
    if applied == "Rescan" {
        let target = typed(input, "target");
        page.title(format!("Asked {target} to look for repos and changes."));
        page.note(format!(
            "Check when it finished with fleetfrog actions rescan --target {}.",
            shell_word(target)
        ));
        return Some(());
    }
    let id = answer["batchId"].as_str()?;
    page.title(match applied {
        "Fetch" => "Started fetching.",
        "Pull" => "Started pulling.",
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
    page.note(format!(
        "See how it went with fleetfrog actions batch --target {id}."
    ));
    Some(())
}
