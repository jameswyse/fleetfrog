use super::super::page::{Page, cell, column, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bytes, counted};
use super::{read, typed};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    name: String,
    description: Option<String>,
    state: String,
    edited_by: Option<String>,
    checksum: Option<String>,
    source: Option<String>,
}

#[derive(Deserialize)]
struct File {
    path: String,
    size: f64,
    #[serde(default)]
    executable: bool,
}

fn capitalised(text: &str) -> String {
    let mut letters = text.chars();
    letters
        .next()
        .map(|first| first.to_uppercase().chain(letters).collect())
        .unwrap_or_default()
}

fn list(page: &mut Page, answer: &Value, items: &[Value]) -> Option<()> {
    let version = answer["version"]
        .as_u64()
        .or_else(|| answer["published"]["version"].as_u64());
    let changes = answer["draftChanges"].as_u64().unwrap_or(0);
    page.title(match (version, changes) {
        (None, _) => "Nothing is published yet".to_owned(),
        (Some(version), 0) => format!("Version {version}"),
        (Some(version), changes) => format!(
            "Version {version} · {} in the draft",
            counted(changes, "change", "changes")
        ),
    });
    if items.is_empty() {
        page.note("No skills or instruction files yet.");
        return Some(());
    }
    let rows = items
        .iter()
        .map(|item| {
            let item: Item = read(item)?;
            let changed = item.state != "published";
            Some(vec![
                cell(&item.name).strong(),
                cell(capitalised(&item.state)).tone(if changed {
                    Tone::Warning
                } else {
                    Tone::Quiet
                }),
                cell(item.description.unwrap_or_default()),
            ])
        })
        .collect::<Option<Vec<_>>>()?;
    page.table(
        0,
        &[
            column("Name"),
            column("State"),
            column("Description").shrinks_to(12).optional(),
        ],
        &rows,
    );
    page.hint("Read one with", "fleetfrog skills show <name>");
    Some(())
}

pub fn show(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Some(files) = answer["files"].as_array() else {
        return list(page, answer, answer["items"].as_array()?);
    };
    let item: Item = read(answer)?;
    let path = answer["path"].as_str()?;
    page.title(&item.name);
    page.facts(
        0,
        &[
            &capitalised(&item.state),
            &item
                .edited_by
                .map(|by| format!("edited by {by}"))
                .unwrap_or_default(),
            &answer["version"]
                .as_u64()
                .map(|version| format!("version {version}"))
                .unwrap_or_default(),
            &item
                .source
                .map(|source| format!("from {source}"))
                .unwrap_or_default(),
        ],
        None,
    );
    if let Some(description) = &item.description {
        page.prose(0, Tone::Plain, description, None);
    }
    if let Some(checksum) = &item.checksum {
        page.pairs(0, &[("Checksum", cell(checksum).quiet().whole())]);
    }
    page.gap();
    let rows = files
        .iter()
        .map(|file| {
            let file: File = read(file)?;
            Some(vec![
                cell(&file.path),
                cell(bytes(file.size)).quiet(),
                cell(if file.executable { "Executable" } else { "" }).quiet(),
            ])
        })
        .collect::<Option<Vec<_>>>()?;
    page.table(
        0,
        &[column("File"), column("Size").right(), column("")],
        &rows,
    );
    page.gap();
    page.heading(path);
    match answer["content"]["text"].as_str() {
        Some(text) => page.verbatim(text),
        None if answer["reason"] == "TooLarge" => {
            page.note("This file is too large to show here. Open it in the dashboard.");
        }
        None => page.note("This file isn't text. Open it in the dashboard."),
    }
    if let Some(next) = answer["content"]["next"].as_u64() {
        page.hint("There's more. Read on with", format!("--offset {next}"));
    }
    let shown = files.iter().filter(|file| file["path"] != path);
    if let Some(other) = shown.filter_map(|file| file["path"].as_str()).next()
        && input.get("path").is_none()
    {
        page.hint(
            "Read another file with",
            format!(
                "fleetfrog skills show {} --path {}",
                shell_word(&item.name),
                shell_word(other)
            ),
        );
    }
    Some(())
}

fn changed(page: &mut Page, answer: &Value, title: String) -> Option<()> {
    answer["name"].as_str()?;
    page.title(title);
    if let Some(checksum) = answer["checksum"].as_str() {
        page.pairs(0, &[("Checksum", cell(checksum).quiet().whole())]);
    }
    page.note("Machines install the draft only after it's published.");
    page.hint("Ask for that with", "fleetfrog skills publish");
    Some(())
}

pub fn written(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let name = typed(input, "name");
    let title = match input["path"].as_str() {
        Some(path) => format!("Saved {path} in {name} to the draft."),
        None => format!("Saved {name} to the draft."),
    };
    changed(page, answer, title)
}

pub fn removed(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let name = typed(input, "name");
    let title = match input["path"].as_str() {
        Some(path) => format!("Removed {path} from {name} in the draft."),
        None => format!("Removed {name} in the draft."),
    };
    changed(page, answer, title)
}

pub fn discarded(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let name = typed(input, "name");
    changed(
        page,
        answer,
        format!("Discarded the draft's change to {name}."),
    )
}
