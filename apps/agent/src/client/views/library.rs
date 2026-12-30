use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bytes, count, counted};
use super::{more, read, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Listing {
    items: Vec<Item>,
    before: Option<String>,
    #[serde(default)]
    archived_matches: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    item: String,
    title: String,
    kind: String,
    size: f64,
    project_name: Option<String>,
    folder: Option<String>,
    saved_at: Option<Utc>,
    #[serde(default)]
    pinned: bool,
    #[serde(rename = "match")]
    found: Option<Match>,
    #[serde(flatten)]
    attribution: super::Attribution,
}

#[derive(Deserialize)]
struct Match {
    version: u64,
    path: String,
    line: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Details {
    item: String,
    title: Option<String>,
    kind: Option<String>,
    version: u64,
    latest_version: Option<u64>,
    project_name: Option<String>,
    folder: Option<String>,
    saved_at: Option<Utc>,
    link: String,
    #[serde(default)]
    files: Vec<File>,
    #[serde(default)]
    file_count: usize,
    #[serde(default)]
    page_storage: Vec<(String, String)>,
    file: Option<File>,
    content: Option<Content>,
    address: Option<String>,
    expires_at: Option<Utc>,
    reason: Option<String>,
    #[serde(flatten)]
    attribution: super::Attribution,
    archived: Option<Archive>,
}

#[derive(Deserialize)]
struct File {
    path: String,
    size: f64,
}

#[derive(Deserialize)]
struct Content {
    text: Option<String>,
    next: Option<u64>,
}

#[derive(Deserialize)]
struct Archive {
    reason: Option<String>,
    #[serde(flatten)]
    attribution: super::Attribution,
}

fn place(project: &Option<String>, folder: &Option<String>) -> String {
    [project, folder]
        .into_iter()
        .flatten()
        .cloned()
        .collect::<Vec<_>>()
        .join(" / ")
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let listing: Listing = read(answer)?;
    let Some(first) = listing.items.first() else {
        if input.as_object().is_some_and(|input| !input.is_empty()) {
            page.title("Nothing in the Library matches.");
        } else {
            page.title("The Library is empty.");
            page.hint(
                "Save a file with",
                "fleetfrog library save <files> --title 'My file'",
            );
        }
        archived_note(page, listing.archived_matches);
        return Some(());
    };
    let by_file = input["sha256"].is_string();
    let matched = listing.items.iter().any(|item| item.found.is_some());
    if matched {
        for item in &listing.items {
            page.line(0, &[cell(&item.title).strong()]);
            if let Some(found) = &item.found {
                if by_file {
                    page.prose(
                        2,
                        Tone::Plain,
                        &format!("version {} · {}", found.version, one_line(&found.path)),
                        None,
                    );
                }
                if let Some(line) = &found.line {
                    page.line(2, &[cell(line)]);
                }
            }
            page.facts(
                2,
                &[
                    &when(page, item.saved_at),
                    &place(&item.project_name, &item.folder),
                    &item.kind,
                    &bytes(item.size),
                    &item.attribution.label(),
                ],
                None,
            );
        }
    } else {
        let rows: Vec<Vec<Cell>> = listing
            .items
            .iter()
            .map(|item| {
                vec![
                    cell(&item.title).strong(),
                    cell(place(&item.project_name, &item.folder)),
                    cell(&item.kind).quiet(),
                    cell(bytes(item.size)),
                    cell(when(page, item.saved_at)).quiet(),
                    cell(item.attribution.label()).quiet(),
                    cell(if item.pinned { "pinned" } else { "" }).tone(Tone::Accent),
                ]
            })
            .collect();
        page.table(
            0,
            &[
                column("TITLE").gives_way_to(30),
                column("WHERE").shrinks_to(12),
                column("KIND").optional(),
                column("SIZE").right().optional(),
                column("SAVED"),
                column("FROM").optional(),
                column("").optional(),
            ],
            &rows,
        );
    }
    let found = first.found.as_ref().filter(|_| by_file);
    let name = if input["archived"] == true || found.is_some() {
        &first.item
    } else {
        &first.title
    };
    let mut open = format!("fleetfrog library show {}", shell_word(name));
    if let Some(found) = found {
        let path = shell_word(&found.path);
        open.push_str(&format!(
            " --version {} --path={}",
            found.version,
            path.strip_prefix("-- ").unwrap_or(&path),
        ));
    }
    page.hint("Open one with", open);
    more(page, listing.before.as_deref());
    archived_note(page, listing.archived_matches);
    Some(())
}

fn archived_note(page: &mut Page, archived: u64) {
    if archived > 0 {
        page.hint(
            &format!(
                "{} left out. See {} with",
                counted(archived, "archived item", "archived items"),
                if archived == 1 { "it" } else { "them" }
            ),
            "--archived",
        );
    }
}

pub fn show(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let item: Details = read(answer)?;
    let file = item.file.as_ref().map(|file| file.path.as_str());
    page.title(item.title.as_deref().or(file).unwrap_or("Library item"));
    let current = item
        .latest_version
        .is_none_or(|latest| latest == item.version);
    let version = match item.latest_version {
        Some(latest) if !current => format!("version {} of {latest}", item.version),
        _ => format!("version {}", item.version),
    };
    let saved = item
        .saved_at
        .map(|at| format!("saved {}", page.screen.when(at)))
        .unwrap_or_default();
    let mut name = shell_word(input["item"].as_str().unwrap_or(&item.item));
    if !current || input["version"].is_u64() {
        name.push_str(&format!(" --version {}", item.version));
    }
    page.facts(
        0,
        &[
            item.kind.as_deref().unwrap_or_default(),
            &version,
            &saved,
            &place(&item.project_name, &item.folder),
            if item.archived.is_some() {
                "archived"
            } else {
                ""
            },
        ],
        None,
    );
    if let Some(archive) = &item.archived {
        if let Some(reason) = &archive.reason {
            page.prose(0, Tone::Plain, &format!("Archived: {reason}"), None);
        }
        let label = archive.attribution.label();
        if !label.is_empty() {
            page.facts(0, &["Archived", &label], None);
        }
    }
    if let Some(source) = &item.attribution.source {
        page.facts(
            0,
            &[&format!(
                "From the {} session “{}”",
                item.attribution.label(),
                source.title.as_deref().unwrap_or("Untitled session")
            )],
            None,
        );
    } else if item.attribution.reported_origin.is_some() {
        page.facts(0, &[&item.attribution.label()], None);
    }
    page.link(0, &item.link);
    if !item.page_storage.is_empty() {
        page.heading("Saved page values");
        for (key, value) in &item.page_storage {
            page.prose(2, Tone::Plain, &format!("{key:?} = {value:?}"), None);
        }
    }
    if item.files.len() > 1 || (item.content.is_none() && !item.files.is_empty()) {
        page.heading("Files");
        let rows: Vec<Vec<Cell>> = item
            .files
            .iter()
            .map(|file| vec![cell(&file.path), cell(bytes(file.size)).quiet()])
            .collect();
        page.table(2, &[column("").shrinks_to(20), column("").right()], &rows);
        let left_out = item.file_count.saturating_sub(item.files.len());
        if left_out > 0 {
            page.line(2, &[cell(format!("and {left_out} more")).quiet()]);
        }
    }
    match item.reason.as_deref() {
        Some("LibraryFileMissing") => {
            page.gap();
            page.prose(
                0,
                Tone::Bad,
                "The file is missing from the Library's folder.",
                None,
            );
        }
        Some(_) => {
            page.gap();
            page.prose(
                0,
                Tone::Bad,
                "The Library's folder can't be read right now. Try again later.",
                None,
            );
        }
        None => {}
    }
    if let Some(address) = &item.address {
        page.gap();
        page.line(
            0,
            &[
                cell("Download link"),
                cell(format!("expires {}", when(page, item.expires_at))).quiet(),
            ],
        );
        page.link(0, address);
    }
    if let Some(content) = &item.content
        && let Some(text) = &content.text
    {
        if item.title.is_some() {
            page.heading(file.unwrap_or("Contents"));
        } else {
            page.gap();
        }
        page.verbatim(text);
        if let Some(next) = content.next {
            let which = file
                .map(|path| format!(" --path {}", shell_word(path)))
                .unwrap_or_default();
            page.hint(
                "There's more. Read on with",
                format!("fleetfrog library show {name}{which} --offset {next}"),
            );
        }
    }
    page.hint(
        if item.file_count == 1 {
            "Get the file with"
        } else {
            "Get the files with"
        },
        format!("fleetfrog library download {name}"),
    );
    Some(())
}

pub fn saved(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let version = answer["version"].as_u64()?;
    let title = input["title"].as_str().or(input["item"].as_str());
    let title = title.map(one_line).unwrap_or("it".into());
    page.title(if version > 1 {
        format!("Saved version {version} of {title}.")
    } else {
        format!("Saved {title} to the Library.")
    });
    page.link(0, answer["link"].as_str()?);
    if let Some(left) = answer["leftOut"].as_array() {
        page.note(format!(
            "Left out {}, such as links and hidden files:",
            counted(left.len() as u64, "file or folder", "files or folders")
        ));
        for path in left.iter().filter_map(Value::as_str).take(10) {
            page.line(2, &[cell(path)]);
        }
    }
    if let Some(similar) = answer["similar"]["items"].as_array() {
        page.hint(
            "If this replaces one of these, archive the old one with",
            "fleetfrog library archive <item>",
        );
        for title in similar.iter().filter_map(|item| item["title"].as_str()) {
            page.line(2, &[cell(title)]);
        }
    }
    if let Some(folders) = answer["folders"]["names"].as_array() {
        let names: Vec<_> = folders.iter().filter_map(Value::as_str).collect();
        page.note(format!(
            "This project has the folders {}.",
            names.join(", ")
        ));
        page.hint(
            "Move the item with",
            format!(
                "fleetfrog library edit {} --folder <folder>",
                shell_word(answer["item"].as_str().unwrap_or(&title))
            ),
        );
    }
    Some(())
}

pub fn downloaded(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let files = answer["files"].as_array()?;
    page.title(format!(
        "Downloaded {} from version {} to {}.",
        counted(files.len() as u64, "file", "files"),
        answer["version"].as_u64()?,
        answer["folder"].as_str()?
    ));
    for file in files.iter().filter_map(Value::as_str).take(20) {
        page.line(2, &[cell(file)]);
    }
    if files.len() > 20 {
        page.line(
            2,
            &[cell(format!("and {} more", count(files.len() as u64 - 20))).quiet()],
        );
    }
    if let Some(missing) = answer["missing"].as_array() {
        page.line(
            0,
            &[cell(format!(
                "The hub no longer has {}:",
                counted(missing.len() as u64, "file", "files")
            ))
            .tone(Tone::Bad)],
        );
        for file in missing.iter().filter_map(Value::as_str) {
            page.line(2, &[cell(file)]);
        }
    }
    Some(())
}

pub fn edited(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    if answer["pageKey"].is_string() {
        page.title("Saved the page value.");
        return Some(());
    }

    if let Some(previous) = answer["previousFolder"].as_str() {
        let folder = answer["folder"].as_str()?;
        page.title(format!("Renamed folder {previous} to {folder}."));
        return Some(());
    }

    let title = answer["title"].as_str()?;
    let mut done = Vec::new();
    if input["title"].is_string() {
        done.push("renamed".to_owned());
    }
    match input["pinned"].as_bool() {
        Some(true) => done.push("pinned".into()),
        Some(false) => done.push("unpinned".into()),
        None => {}
    }
    match input["project"].as_str() {
        Some(project) => done.push(format!("moved to {project}")),
        None if input["folder"].is_string() => done.push("moved".into()),
        None => {}
    }
    if let Some(folder) = input["folder"].as_str().filter(|folder| !folder.is_empty()) {
        done.push(format!("filed under {folder}"));
    }
    page.title(format!("Updated {title}: {}.", done.join(", ")));
    Some(())
}

pub fn archived(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    answer["item"].as_str()?;
    let item = typed(input, "item");
    page.title(format!("Archived {item}."));
    page.hint(
        "Bring it back with",
        format!("fleetfrog library restore {}", shell_word(item)),
    );
    Some(())
}

fn target(name: &str, version: &Value) -> String {
    match version.as_u64() {
        Some(number) => format!("{name} · version {number}"),
        None => name.to_owned(),
    }
}

pub fn trashed(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let items = answer["items"].as_array()?;
    if items.is_empty() {
        page.title("The Library Trash is empty.");
    }
    for item in items {
        page.title(target(item["title"].as_str()?, &item["version"]));
        page.line(2, &[cell(item["item"].as_str()?)]);
        page.facts(
            2,
            &[
                &bytes(item["size"].as_f64()?),
                &format!(
                    "Erased after {}",
                    when(page, Some(read(&item["erasedAfter"])?))
                ),
            ],
            None,
        );
    }
    Some(())
}

pub fn trash(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let item = answer["item"].as_str()?;
    let restore = answer["version"]
        .as_u64()
        .map(|n| format!("--version {n}"))
        .unwrap_or_else(|| "--trash".into());
    page.title(format!(
        "{} is in the Trash.",
        target(typed(input, "item"), &answer["version"])
    ));
    page.hint(
        "Bring it back with",
        format!("fleetfrog library restore {} {restore}", shell_word(item)),
    );
    Some(())
}

pub fn cancel(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    page.title(format!(
        "Requested cancellation of upload {}.",
        answer["save"].as_str()?
    ));
    Some(())
}

pub fn storage(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let used = bytes(answer["used"].as_f64()?);
    if answer.get("free").is_some() {
        page.title(format!("All Libraries · {used} used"));
        if let Some(free) = answer["free"].as_f64() {
            page.line(2, &[cell(format!("{} free", bytes(free)))]);
        }
    } else {
        let limit = answer["storageAllowanceBytes"]
            .as_f64()
            .map(bytes)
            .unwrap_or_else(|| "Unlimited".into());
        page.title(format!("Your Library · {used} used · {limit} allowance"));
    }
    if let Some(reason) = answer["unavailable"].as_str() {
        page.line(2, &[cell(format!("Storage unavailable ({reason})"))]);
    }
    if let Some(missing) = answer["missing"].as_array() {
        if missing.is_empty() && answer["unavailable"].is_null() {
            page.title("No missing files reported in your Library.");
        }
        if !missing.is_empty() {
            page.title("Known missing files in your Library");
        }
        for item in missing {
            page.title(format!(
                "Missing from {}",
                target(item["title"].as_str()?, &item["version"])
            ));
            page.line(2, &[cell(item["item"].as_str()?)]);
            for path in item["paths"].as_array()? {
                page.line(2, &[cell(path.as_str()?)]);
            }
        }
    }
    Some(())
}

pub fn restored(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let link = answer["link"].as_str()?;
    let name = target(typed(input, "item"), &answer["version"]);
    if answer["status"] == "OutOfTrash" {
        page.title(format!("{name} is out of the Trash."));
    } else {
        page.title(format!("Restored {name}."));
    }
    page.link(0, link);
    Some(())
}
