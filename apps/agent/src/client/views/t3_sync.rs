use super::super::page::{Page, cell, one_line};
use super::super::terminal::Tone;
use super::super::values::counted;
use super::read;
use serde::Deserialize;
use serde_json::Value;

const ASKS: &str = "Nothing changes until you approve it.";

#[derive(Deserialize)]
struct Plan {
    projects: Vec<Project>,
    machines: Vec<Machine>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Machine {
    machine_id: String,
    label: String,
    problem: Option<String>,
}

#[derive(Deserialize)]
struct Project {
    name: String,
    machines: Vec<OnMachine>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OnMachine {
    machine_id: String,
    changes: Vec<Change>,
}

#[derive(Deserialize)]
struct Folder {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OwnSettings {
    scripts: Vec<String>,
    default_model: bool,
    new_threads: bool,
    others: u64,
}

#[derive(Deserialize)]
#[serde(tag = "_tag")]
enum Change {
    Add {
        chosen: bool,
        folders: Vec<Folder>,
    },
    #[serde(rename_all = "camelCase")]
    Update {
        chosen: bool,
        renamed_from: Option<String>,
        icon: bool,
        folders: Vec<Folder>,
        restores: bool,
    },
    #[serde(rename_all = "camelCase")]
    Archive {
        chosen: bool,
        title: String,
        unfinished: bool,
        own_settings: Option<OwnSettings>,
    },
    FolderTaken {
        by: String,
    },
}

fn paths(folders: &[Folder]) -> String {
    folders
        .iter()
        .map(|folder| folder.path.as_str())
        .collect::<Vec<_>>()
        .join(", ")
}

impl Change {
    fn chosen(&self) -> bool {
        match self {
            Change::Add { chosen, .. }
            | Change::Update { chosen, .. }
            | Change::Archive { chosen, .. } => *chosen,
            Change::FolderTaken { .. } => false,
        }
    }

    fn describe(&self) -> String {
        match self {
            Change::Add { folders, .. } => format!("Add with {}", paths(folders)),
            Change::Update {
                renamed_from,
                icon,
                folders,
                restores,
                ..
            } => {
                let parts = [
                    restores.then(|| "unarchive".to_owned()),
                    renamed_from
                        .as_ref()
                        .map(|name| format!("rename from “{name}”")),
                    icon.then(|| "change icon".to_owned()),
                    (!folders.is_empty()).then(|| format!("add {}", paths(folders))),
                ];
                format!(
                    "Update: {}",
                    parts.into_iter().flatten().collect::<Vec<_>>().join(", ")
                )
            }
            Change::Archive { title, .. } => format!("Archive “{title}”"),
            Change::FolderTaken { by } => {
                format!("Can't add it, because its folder belongs to “{by}”")
            }
        }
    }

    fn show_archive_notes(&self, page: &mut Page) {
        if let Change::Archive {
            unfinished,
            own_settings,
            ..
        } = self
        {
            if *unfinished {
                page.prose(
                    4,
                    Tone::Quiet,
                    "Unfinished threads stay under this project.",
                    None,
                );
            }

            if own_settings.as_ref().is_none_or(|settings| {
                !settings.scripts.is_empty()
                    || settings.default_model
                    || settings.new_threads
                    || settings.others > 0
            }) {
                page.prose(
                    4,
                    Tone::Quiet,
                    "Any custom settings stay with the archived project.",
                    None,
                );
            }
        }
    }
}

fn describe_problem(problem: &str) -> &'static str {
    match problem {
        "NotAllowed" => "“Sync projects to T3 Code” is turned off.",
        "NotInstalled" => "T3 Code isn't installed.",
        "NotRunning" => "T3 Code isn't running.",
        "VersionMismatch" => {
            "T3 Code and its t3 command are different versions. Run t3 update, then restart T3 Code."
        }
        "Offline" => "Offline.",
        "OldAgent" => "Update the FleetFrog agent.",
        _ => "FleetFrog couldn't check T3 Code.",
    }
}

fn projects_to_sync(plan: &Plan) -> u64 {
    plan.projects
        .iter()
        .filter(|project| {
            project
                .machines
                .iter()
                .any(|machine| machine.changes.iter().any(Change::chosen))
        })
        .count() as u64
}

pub fn show(page: &mut Page, current: &Value) -> Option<()> {
    let plan: Plan = read(current)?;
    if plan.projects.is_empty() {
        page.title(if plan.machines.iter().any(|each| each.problem.is_none()) {
            "T3 Code matches FleetFrog on the machines FleetFrog could check."
        } else {
            "No machine is ready to sync."
        });
    }
    for project in &plan.projects {
        page.heading(&project.name);
        for machine in &project.machines {
            let label = plan
                .machines
                .iter()
                .find(|each| each.machine_id == machine.machine_id)
                .map_or("a machine", |each| each.label.as_str());
            page.line(2, &[cell(label).strong()]);
            for change in &machine.changes {
                let left_out = !matches!(change, Change::FolderTaken { .. }) && !change.chosen();
                page.prose(
                    4,
                    if change.chosen() {
                        Tone::Plain
                    } else {
                        Tone::Quiet
                    },
                    &one_line(&format!(
                        "{}{}",
                        change.describe(),
                        if left_out { " (not included)" } else { "" }
                    )),
                    None,
                );
                change.show_archive_notes(page);
            }
        }
    }
    let problems: Vec<(&str, &str)> = plan
        .machines
        .iter()
        .filter_map(|machine| Some((machine.label.as_str(), machine.problem.as_deref()?)))
        .collect();
    if !problems.is_empty() {
        page.heading("Not checked");
        for (label, problem) in problems {
            page.line(2, &[cell(label), cell(describe_problem(problem)).quiet()]);
        }
    }
    if projects_to_sync(&plan) > 0 {
        page.hint(
            "Ask to make these changes with",
            "fleetfrog actions run sync-to-t3-code",
        );
        page.note(ASKS);
    }
    Some(())
}

pub fn question(current: &Value, change: &Value) -> Option<String> {
    let plan: Plan = read(current)?;
    let subject = match change["keys"].as_array() {
        Some(keys) => counted(keys.len() as u64, "change", "changes"),
        None => counted(projects_to_sync(&plan), "project", "projects"),
    };
    Some(format!("Ask to sync {subject} to T3 Code? {ASKS}"))
}
