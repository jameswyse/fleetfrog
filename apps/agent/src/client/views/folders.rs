use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{count, counted};
use super::{read, repo_name, typed};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Folders {
    name: String,
    blocked: Option<String>,
    folders: Vec<Folder>,
    archive_folder: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Folder {
    path: String,
    status: Option<String>,
    default: bool,
    copies_only_here: u64,
}

pub fn list(page: &mut Page, current: &Value) -> Option<()> {
    let machine: Folders = read(current)?;
    page.title(format!(
        "Where FleetFrog looks for repos on {}",
        machine.name
    ));
    page.gap();
    let mut rows: Vec<Vec<Cell>> = machine
        .folders
        .iter()
        .map(|folder| {
            vec![
                cell(&folder.path).strong(),
                cell(count(folder.copies_only_here)),
                match folder.status.as_deref() {
                    Some("Folder") if folder.default => cell("default for new clones").quiet(),
                    Some("Folder") => cell(""),
                    Some("Missing") => cell("missing").tone(Tone::Bad),
                    Some("NotFolder") => cell("not a folder").tone(Tone::Bad),
                    Some("Unavailable") => cell("can't be read").tone(Tone::Bad),
                    _ => cell("not checked yet").quiet(),
                },
            ]
        })
        .collect();
    if let Some(archive) = &machine.archive_folder {
        rows.push(vec![cell(archive), cell(""), cell("archive").quiet()]);
    }
    if rows.is_empty() {
        page.prose(0, Tone::Plain, "No folders yet.", None);
    }
    page.table(
        0,
        &[
            column("FOLDER").shrinks_to(16).keeps_end(),
            column("COPIES").right(),
            column("").shrinks_to(12),
        ],
        &rows,
    );
    if let Some(blocked) = &machine.blocked {
        page.gap();
        page.prose(0, Tone::Warning, blocked, None);
        return Some(());
    }
    page.hint(
        "Add one with",
        format!(
            "fleetfrog actions run folders --target {} change=Add path=<folder>",
            shell_word(&machine.name)
        ),
    );
    page.note("Use change=Create to retry a listed folder or the Archive folder. MakeDefault sets the clone destination. Remove deletes no files.");
    Some(())
}

pub fn question(current: &Value, change: &Value) -> Option<String> {
    let machine: Folders = read(current)?;
    let path = change["path"].as_str()?;
    let shown = one_line(path);
    let name = one_line(&machine.name);
    Some(match change["change"].as_str()? {
        "Add" => format!("Look for repos in {shown} on {name}?"),
        "Create" => format!("Create {shown} on {name}?"),
        "MakeDefault" => format!("Suggest {shown} for new clones on {name}?"),
        _ => {
            let copies = machine
                .folders
                .iter()
                .find(|folder| folder.path == path)
                .map_or(0, |folder| folder.copies_only_here);
            format!(
                "Stop looking for repos in {shown} on {name}? FleetFrog stops tracking {} there. No files are deleted.",
                counted(copies, "copy", "copies")
            )
        }
    })
}

pub fn changed(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    #[derive(Deserialize)]
    struct Untracked {
        total: u64,
        copies: Vec<Copy>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Copy {
        repository_key: String,
        path: String,
    }
    let result = &answer["result"];
    if result["stopsTracking"].is_object() {
        let untracked: Untracked = read(&result["stopsTracking"])?;
        page.title("Removed the folder from the list. No files were deleted.");
        if untracked.total > 0 {
            page.heading(format!(
                "FleetFrog stops tracking {}",
                counted(untracked.total, "copy", "copies")
            ));
            let rows: Vec<Vec<Cell>> = untracked
                .copies
                .iter()
                .map(|copy| {
                    vec![
                        cell(repo_name(&copy.repository_key)),
                        cell(&copy.path).quiet(),
                    ]
                })
                .collect();
            page.table(
                2,
                &[
                    column("").shrinks_to(14),
                    column("").shrinks_to(14).keeps_end(),
                ],
                &rows,
            );
            page.note("Add the folder again to find them.");
        }
        return Some(());
    }
    if let Some(message) = result["folder"]["message"].as_str() {
        page.title("The folder is listed, but it couldn't be created.");
        page.prose(0, Tone::Bad, &one_line(message), None);
    } else {
        page.title("Saved.");
        if result.is_null() {
            page.note(answer["help"].as_str().unwrap_or_default());
        }
    }
    page.hint(
        "See the folders with",
        format!(
            "fleetfrog actions folders --target {}",
            shell_word(typed(input, "target"))
        ),
    );
    Some(())
}
