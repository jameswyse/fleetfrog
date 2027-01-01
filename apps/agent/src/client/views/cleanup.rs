use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bytes, counted};
use super::inspections::BorrowingClones;
use super::{inspections, place_name, read, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::{Value, json};

const NAMED: usize = 5;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Place {
    machine_id: String,
    machine: String,
    path: String,
    repository_key: String,
    blocked: Option<String>,
    moves_to: Option<String>,
    worktrees: Option<Vec<Move>>,
    local_work: Option<LocalWork>,
    borrowing_clones: Option<BorrowingClones>,
}

#[derive(Deserialize)]
struct Move {
    from: String,
    to: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalWork {
    head: Head,
    changed_files: u64,
    untracked_files: u64,
    stashes: Stashes,
    unpushed_branches: Vec<Branch>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head {
    #[serde(default)]
    unpushed_commits: u64,
}

#[derive(Deserialize)]
struct Stashes {
    total: u64,
    messages: Vec<String>,
}

#[derive(Deserialize)]
struct Branch {
    name: String,
}

const SCANNED: &str = "The last scan doesn't count ignored files, or changes in linked worktrees.";
const RENAMED: &str = "FleetFrog adds a number if something is already there.";
const OTHERS: &str = "Add --json to see what to give for the others.";

fn list_of(names: &[&str], total: u64) -> String {
    let shown = names.len().min(NAMED);
    let mut parts: Vec<String> = names[..shown].iter().map(|name| one_line(name)).collect();
    let more = total.saturating_sub(shown as u64);
    if more > 0 && shown > 0 {
        parts.push(format!("{more} more"));
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!(" ({})", parts.join("; "))
    }
}

impl LocalWork {
    fn parts(&self, named: bool) -> Vec<String> {
        let branches: Vec<&str> = self
            .unpushed_branches
            .iter()
            .map(|branch| branch.name.as_str())
            .collect();
        let stashes: Vec<&str> = self.stashes.messages.iter().map(String::as_str).collect();
        [
            (self.changed_files, "changed file", "changed files", &[][..]),
            (
                self.untracked_files,
                "untracked file",
                "untracked files",
                &[],
            ),
            (self.stashes.total, "stash", "stashes", &stashes),
            (
                branches.len() as u64,
                "unpushed branch",
                "unpushed branches",
                &branches,
            ),
            (
                self.head.unpushed_commits,
                "unpushed commit on no branch",
                "unpushed commits on no branch",
                &[],
            ),
        ]
        .into_iter()
        .filter(|(total, ..)| *total > 0)
        .map(|(total, one, many, names)| {
            let names = if named {
                list_of(names, total)
            } else {
                String::new()
            };
            format!("{}{names}", counted(total, one, many))
        })
        .collect()
    }
}

impl Place {
    fn on(&self) -> String {
        format!(
            "{} on {}",
            place_name(&self.repository_key, &self.path),
            self.machine
        )
    }

    fn work(&self) -> Cell {
        match &self.local_work {
            None => cell("unknown, the last scan failed").tone(Tone::Warning),
            Some(work) => {
                let parts = work.parts(false);
                if parts.is_empty() {
                    cell("none").quiet()
                } else {
                    cell(parts.join(", "))
                }
            }
        }
    }

    fn show(&self, page: &mut Page) {
        page.gap();
        page.title(one_line(&self.on()));
        let to = self.moves_to.as_deref().unwrap_or_default();
        let mut rows = vec![vec![cell(&self.path), cell(to)]];
        rows.extend(
            self.worktrees
                .iter()
                .flatten()
                .map(|tree| vec![cell(&tree.from), cell(&tree.to)]),
        );
        page.table(
            2,
            &[
                column("FROM").shrinks_to(10).keeps_end(),
                column("TO").shrinks_to(10).keeps_end(),
            ],
            &rows,
        );
        if let Some(reason) = &self.blocked {
            page.prose(2, Tone::Warning, &one_line(reason), None);
        }
        let (tone, work) = match &self.local_work {
            None => (
                Tone::Warning,
                "The last scan failed, so its changes and linked worktrees aren't known.".into(),
            ),
            Some(work) => {
                let parts = work.parts(true);
                if parts.is_empty() {
                    (Tone::Quiet, "No local work in the last scan.".into())
                } else {
                    (Tone::Plain, format!("Only here: {}", parts.join(", ")))
                }
            }
        };
        page.prose(2, tone, &work, None);
        if let Some(clones) = &self.borrowing_clones {
            page.prose(
                2,
                Tone::Warning,
                &one_line(&clones.breaking("archive")),
                None,
            );
        }
    }
}

fn why(page: &mut Page, area: &str, blocked: &[&Place]) {
    if blocked.is_empty() {
        return;
    }
    page.heading(format!("Can't {area}"));
    let mut reasons: Vec<(&str, &str, Vec<&str>)> = Vec::new();
    for place in blocked {
        let machine = place.machine.as_str();
        let reason = place.blocked.as_deref().unwrap_or_default();
        let repo = place_name(&place.repository_key, &place.path);
        match reasons
            .iter_mut()
            .find(|(on, why, _)| (*on, *why) == (machine, reason))
        {
            Some((.., repos)) => repos.push(repo),
            None => reasons.push((machine, reason, vec![repo])),
        }
    }
    for (machine, reason, repos) in reasons {
        page.prose(
            0,
            Tone::Warning,
            &one_line(&format!("{machine}: {reason}")),
            None,
        );
        page.prose(2, Tone::Plain, &one_line(&repos.join(", ")), None);
    }
}

pub fn places(page: &mut Page, current: &Value, area: &str, input: &Value) -> Option<()> {
    let places: Vec<Place> = read(current)?;
    let target = typed(input, "target");
    let first = places.first()?;
    let (ready, blocked): (Vec<&Place>, Vec<&Place>) =
        places.iter().partition(|place| place.blocked.is_none());
    if places
        .iter()
        .any(|place| place.repository_key != first.repository_key)
    {
        let rows: Vec<Vec<Cell>> = ready
            .iter()
            .map(|place| {
                vec![
                    cell(place_name(&place.repository_key, &place.path)).strong(),
                    cell(&place.machine),
                    place.work(),
                    cell(&place.path).quiet(),
                ]
            })
            .collect();
        if !rows.is_empty() {
            page.table(
                0,
                &[
                    column("REPO").shrinks_to(14),
                    column("MACHINE").shrinks_to(10),
                    column("ONLY HERE").shrinks_to(14),
                    column("FOLDER").shrinks_to(14).keeps_end().optional(),
                ],
                &rows,
            );
        }
        why(page, area, &blocked);
        if !ready.is_empty() {
            page.note(SCANNED);
        }
        if let Some(place) = ready.first() {
            page.hint(
                "See where one moves with",
                format!(
                    "fleetfrog actions {area} --target {}",
                    shell_word(&place.repository_key)
                ),
            );
        }
        return Some(());
    }
    for place in &places {
        place.show(page);
    }
    let Some(place) = ready.first() else {
        page.note(SCANNED);
        return Some(());
    };
    page.note(if area == "archive" {
        "The whole folder moves, ignored files too. A program using it can break."
    } else {
        "The whole folder moves back, with the worktrees archived with it."
    });
    page.note(RENAMED);
    page.note(SCANNED);
    let mut command = format!(
        "fleetfrog actions run {area} --target {}",
        shell_word(target)
    );
    if ready.len() > 1 {
        let copies = json!([{"machineId": place.machine_id, "path": place.path}]);
        command.push(' ');
        command.push_str(&shell_word(&format!("copies={copies}")));
    }
    let one = match places.len() {
        1 => "it".into(),
        _ => format!("the one on {}", one_line(&place.machine)),
    };
    page.hint(
        &if area == "archive" {
            format!("Archive {one} with")
        } else {
            format!("Move {one} back with")
        },
        command,
    );
    if ready.len() > 1 {
        page.note(OTHERS);
    }
    if area == "archive" {
        page.hint(
            "Put it back later with",
            format!(
                "fleetfrog actions unarchive --target {}",
                shell_word(target)
            ),
        );
    }
    Some(())
}

pub fn place_question(page: &mut Page, current: &Value, area: &str) -> Option<String> {
    let places: Vec<Place> = read(current)?;
    for place in &places {
        place.show(page);
    }
    page.note(RENAMED);
    page.note(SCANNED);
    page.gap();
    let what = match &places[..] {
        [] => return None,
        [place] => format!("{} on {}", one_line(&place.path), one_line(&place.machine)),
        many => format!("these {} copies", many.len()),
    };
    Some(if area == "archive" {
        format!("Archive {what}?")
    } else {
        format!("Take {what} out of the Archive?")
    })
}

fn trash_contents(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Trash {
        name: String,
        blocked: Option<String>,
        stashes: Stashes,
        linked_worktrees: Vec<Worktree>,
        deleted_for_good_after_days: Option<u64>,
    }
    #[derive(Deserialize)]
    struct Worktree {
        path: String,
        branch: Option<String>,
    }
    let trash: Trash = read(current)?;
    let mut counts = inspections::with_counts(current)?;
    counts["stashes"] = json!(trash.stashes.total);
    counts["linkedWorktrees"] = json!(trash.linked_worktrees.len());
    counts["unpushedBranches"] = json!(current["unpushedBranches"].as_array()?.len());
    inspections::place(page, current)?;
    inspections::contents(page, read(&counts)?);
    if current["names"].is_null() && !trash.stashes.messages.is_empty() {
        page.heading("Stashes, as of the last scan");
        for message in &trash.stashes.messages {
            page.line(2, &[cell(message)]);
        }
    }
    if !trash.linked_worktrees.is_empty() {
        page.heading("Linked worktrees that go with it");
        let rows: Vec<Vec<Cell>> = trash
            .linked_worktrees
            .iter()
            .map(|tree| {
                vec![
                    cell(&tree.path),
                    cell(tree.branch.as_deref().unwrap_or("no branch")).quiet(),
                ]
            })
            .collect();
        page.table(
            2,
            &[
                column("").shrinks_to(14).keeps_end(),
                column("").shrinks_to(12),
            ],
            &rows,
        );
    }
    inspections::name_all(page, current)?;
    page.gap();
    if let Some(reason) = &trash.blocked {
        page.prose(0, Tone::Warning, &one_line(reason), None);
    }
    let machine = one_line(&trash.name);
    page.prose(
        0,
        Tone::Plain,
        &match trash.deleted_for_good_after_days {
            Some(days) => format!(
                "It goes to the Trash on {machine}. FleetFrog deletes it for good after {}.",
                counted(days, "day", "days")
            ),
            None => format!(
                "It goes to the Trash on {machine} and stays there until someone empties it."
            ),
        },
        None,
    );
    Some(())
}

fn build_contents(page: &mut Page, current: &Value, selected: Option<&[Value]>) -> Option<()> {
    let copies = current["copies"].as_array()?;
    if copies.is_empty() {
        if let Some(reason) = current["blocked"].as_str() {
            page.prose(0, Tone::Warning, &one_line(reason), None);
            return Some(());
        }
        page.prose(
            0,
            Tone::Plain,
            "No build folders found. Measure disk use to check again.",
            None,
        );
    }
    for copy in copies {
        if selected.is_some_and(|paths| !paths.contains(&copy["path"])) {
            continue;
        }
        page.heading(one_line(copy["path"].as_str()?));
        if let Some(reason) = copy["blocked"].as_str() {
            page.prose(2, Tone::Warning, &one_line(reason), None);
            continue;
        }
        page.prose(
            2,
            Tone::Plain,
            &format!("About {}", bytes(copy["bytes"].as_f64()?)),
            None,
        );
        for folder in copy["folders"].as_array()? {
            page.prose(2, Tone::Plain, &one_line(folder.as_str()?), None);
        }
    }
    Some(())
}

pub fn build_files(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    build_contents(page, current, None)?;
    if let Some(copy) = current["copies"]
        .as_array()?
        .iter()
        .find(|copy| copy["blocked"].is_null())
    {
        let paths = json!([copy["path"]]);
        page.hint(
            "Ask for approval with",
            format!(
                "fleetfrog actions run clear-build-files --target {} {}",
                shell_word(typed(input, "target")),
                shell_word(&format!("paths={paths}"))
            ),
        );
    }
    Some(())
}

pub fn build_question(page: &mut Page, current: &Value, change: &Value) -> Option<String> {
    build_contents(page, current, Some(change["paths"].as_array()?))?;
    page.prose(
        0,
        Tone::Warning,
        "Approval permanently deletes everything in these build folders. The code stays.",
        None,
    );
    Some("Ask to clear these build folders?".into())
}

pub fn trash(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    trash_contents(page, current)?;
    if current["blocked"].is_null() {
        if current["caches"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
        {
            page.note("To ask for approval to delete caches when moving the copy, add remove-caches=true.");
        }
        page.hint(
            "Move it there with",
            format!(
                "fleetfrog actions run trash --target {}",
                shell_word(typed(input, "target"))
            ),
        );
        page.hint(
            "Put it back later with",
            format!(
                "fleetfrog actions restore --target {}",
                current["machineId"].as_str()?
            ),
        );
    }
    Some(())
}

pub fn trash_question(page: &mut Page, current: &Value, change: &Value) -> Option<String> {
    trash_contents(page, current)?;
    page.gap();
    if change["removeCaches"] == true {
        return Some(
            "Ask to move this copy to the Trash and permanently delete its caches?".into(),
        );
    }
    Some(format!(
        "Move {} on {} to the Trash?",
        one_line(current["path"].as_str()?),
        one_line(current["name"].as_str()?)
    ))
}

const ASKS: &str = "Nothing is deleted until you approve it.";

fn deletion_contents(page: &mut Page, current: &Value) -> Option<()> {
    let mut counts = inspections::with_counts(current)?;
    counts["unpushedBranches"] = json!(current["unpushedBranches"].as_array()?.len());
    counts["deletionProblem"] = Value::Null;
    inspections::place(page, current)?;
    inspections::contents(page, read(&counts)?);
    inspections::name_all(page, current)?;
    page.gap();
    if let Some(reason) = current["blocked"].as_str() {
        page.prose(0, Tone::Warning, &one_line(reason), None);
        return Some(());
    }
    page.prose(
        0,
        Tone::Warning,
        "This skips the Trash, so nothing here can be put back.",
        None,
    );
    Some(())
}

pub fn delete_copy(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    deletion_contents(page, current)?;
    if current["blocked"].is_null() {
        let id = shell_word(typed(input, "target"));
        page.hint(
            "Ask to delete it for good with",
            format!("fleetfrog actions run delete-copy --target {id}"),
        );
        page.note(ASKS);
        page.hint(
            "Move it to the Trash instead with",
            format!("fleetfrog actions trash --target {id}"),
        );
    }
    Some(())
}

pub fn delete_copy_question(page: &mut Page, current: &Value) -> Option<String> {
    deletion_contents(page, current)?;
    page.gap();
    Some(format!(
        "Ask to delete {} on {} for good? {ASKS}",
        one_line(current["path"].as_str()?),
        one_line(current["name"].as_str()?)
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Trashed {
    machine_id: String,
    machine: String,
    item: Value,
    name: String,
    commit: Option<String>,
    size_bytes: Option<f64>,
    #[serde(default)]
    worktrees: Vec<String>,
    trashed_at: Option<Utc>,
    kept_until: Option<Utc>,
    blocked: Option<String>,
}

impl Trashed {
    fn is_folder(&self) -> bool {
        self.item["_tag"] == "Checkout"
    }

    fn folder(&self) -> &str {
        self.item["path"].as_str().unwrap_or(&self.name)
    }

    fn short_commit(&self) -> &str {
        let commit = self.commit.as_deref().unwrap_or_default();
        commit.get(..7).unwrap_or(commit)
    }

    fn in_full(&self) -> String {
        let what = match self.item["_tag"].as_str() {
            Some(kind @ ("Branch" | "Stash")) => format!(
                "the {} {} ({}) in {}",
                kind.to_lowercase(),
                self.name,
                self.short_commit(),
                self.folder()
            ),
            _ if self.worktrees.is_empty() => self.name.clone(),
            _ => format!(
                "{} and its worktrees {}",
                self.name,
                self.worktrees.join(", ")
            ),
        };
        one_line(&format!("{what} on {}", self.machine))
    }
}

fn trashed_tables(page: &mut Page, items: &[Trashed], folder: &'static str) {
    let (folders, rest): (Vec<&Trashed>, Vec<&Trashed>) =
        items.iter().partition(|item| item.is_folder());
    if !folders.is_empty() {
        page.heading("Folders");
        let rows: Vec<Vec<Cell>> = folders
            .iter()
            .map(|item| {
                vec![
                    cell(&item.name).strong(),
                    cell(&item.machine),
                    cell(item.size_bytes.map(bytes).unwrap_or_default()),
                    cell(when(page, item.trashed_at)),
                    match item.kept_until {
                        Some(until) => cell(page.screen.when(until)).tone(Tone::Warning),
                        None => cell("when emptied").quiet(),
                    },
                ]
            })
            .collect();
        page.table(
            0,
            &[
                column(folder).shrinks_to(14).keeps_end(),
                column("MACHINE").shrinks_to(10),
                column("SIZE").right().optional(),
                column("TRASHED").optional(),
                column("DELETED"),
            ],
            &rows,
        );
        for item in folders.iter().filter(|item| !item.worktrees.is_empty()) {
            page.prose(
                0,
                Tone::Quiet,
                &format!(
                    "With {}: {}",
                    one_line(&item.name),
                    item.worktrees
                        .iter()
                        .map(|path| one_line(path))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                None,
            );
        }
    }
    if !rest.is_empty() {
        page.heading("Branches and stashes");
        let rows: Vec<Vec<Cell>> = rest
            .iter()
            .map(|item| {
                vec![
                    cell(&item.name).strong(),
                    cell(if item.item["_tag"] == "Branch" {
                        "branch"
                    } else {
                        "stash"
                    }),
                    cell(item.short_commit()).quiet(),
                    cell(item.folder()),
                    cell(&item.machine),
                    cell(when(page, item.trashed_at)),
                ]
            })
            .collect();
        page.table(
            0,
            &[
                column("NAME").shrinks_to(14),
                column(""),
                column("COMMIT"),
                column("FOLDER").shrinks_to(14).keeps_end(),
                column("MACHINE").shrinks_to(10),
                column("TRASHED").optional(),
            ],
            &rows,
        );
    }
    let mut reasons: Vec<&str> = Vec::new();
    for reason in items.iter().filter_map(|item| item.blocked.as_deref()) {
        if !reasons.contains(&reason) {
            reasons.push(reason);
        }
    }
    if !reasons.is_empty() {
        page.gap();
        for reason in reasons {
            page.prose(0, Tone::Warning, &one_line(reason), None);
        }
    }
}

pub fn trashed(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    let items: Vec<Trashed> = read(current)?;
    trashed_tables(page, &items, "GOES BACK TO");
    let mut ready = items.iter().filter(|item| item.blocked.is_none());
    let Some(item) = ready.next() else {
        return Some(());
    };
    let mut command = format!(
        "fleetfrog actions run restore --target {}",
        shell_word(typed(input, "target"))
    );
    let several_ready = ready.next().is_some();
    if several_ready {
        let chosen = json!([{"machineId": item.machine_id, "item": item.item}]);
        command.push(' ');
        command.push_str(&shell_word(&format!("items={chosen}")));
    }
    page.hint(
        &if items.len() == 1 {
            "Put it back with".into()
        } else {
            format!("Put {} back with", one_line(&item.name))
        },
        command,
    );
    if several_ready {
        page.note(OTHERS);
    }
    page.note("FleetFrog picks another name if the old one is taken.");
    Some(())
}

pub fn deletable(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    let items: Vec<Trashed> = read(current)?;
    trashed_tables(page, &items, "FOLDER");
    let ready: Vec<&Trashed> = items.iter().filter(|item| item.blocked.is_none()).collect();
    let Some(item) = ready.first() else {
        return Some(());
    };
    let command = format!(
        "fleetfrog actions run empty-trash --target {}",
        shell_word(typed(input, "target"))
    );
    if let [item] = ready[..] {
        page.hint(
            &format!("Ask to delete {} for good with", one_line(&item.name)),
            command,
        );
    } else {
        let chosen = json!([{"machineId": item.machine_id, "item": item.item}]);
        page.hint(
            &format!("Ask to delete all {} for good with", ready.len()),
            &command,
        );
        page.hint(
            &format!("Ask for only {} with", one_line(&item.name)),
            format!("{command} {}", shell_word(&format!("items={chosen}"))),
        );
        page.note(OTHERS);
    }
    page.note(ASKS);
    Some(())
}

fn chosen_items(current: &Value, change: &Value) -> Option<Vec<Trashed>> {
    let chosen = change["items"].as_array()?;
    let mut items: Vec<Trashed> = read(current)?;
    items.retain(|item| {
        chosen
            .iter()
            .any(|one| one["machineId"] == item.machine_id && one["item"] == item.item)
    });
    (items.len() == chosen.len()).then_some(items)
}

pub fn deletion_question(page: &mut Page, current: &Value, change: &Value) -> Option<String> {
    let items = chosen_items(current, change)?;
    if let [item] = &items[..] {
        return Some(format!("Ask to delete {} for good? {ASKS}", item.in_full()));
    }
    for item in &items {
        page.prose(0, Tone::Plain, &item.in_full(), None);
    }
    page.gap();
    (!items.is_empty()).then(|| format!("Ask to delete these {} for good? {ASKS}", items.len()))
}

pub fn restore_question(page: &mut Page, current: &Value, change: &Value) -> Option<String> {
    let items = chosen_items(current, change)?;
    if let [item] = &items[..] {
        return Some(format!("Put {} back?", item.in_full()));
    }
    for item in &items {
        page.prose(0, Tone::Plain, &item.in_full(), None);
    }
    page.gap();
    (!items.is_empty()).then(|| format!("Put these {} back?", items.len()))
}

pub fn forgettable(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Machine {
        machine_id: String,
        name: String,
        copies: Vec<Copy>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Copy {
        repository_key: String,
        path: String,
        last_scanned_at: Option<Utc>,
    }
    let machine: Machine = read(current)?;
    let Some(first) = machine.copies.first() else {
        page.title(format!(
            "{} has no unavailable copies to take off the list.",
            machine.name
        ));
        return Some(());
    };
    page.title(format!("Copies on {} that can't be read", machine.name));
    page.gap();
    let rows: Vec<Vec<Cell>> = machine
        .copies
        .iter()
        .map(|copy| {
            vec![
                cell(place_name(&copy.repository_key, &copy.path)).strong(),
                cell(&copy.path),
                cell(when(page, copy.last_scanned_at)).quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("REPO").shrinks_to(14),
            column("FOLDER").shrinks_to(14).keeps_end(),
            column("LAST READ").optional(),
        ],
        &rows,
    );
    page.hint(
        "Take one off the list with",
        format!(
            "fleetfrog actions run forget --target {} {}",
            machine.machine_id,
            shell_word(&format!("path={}", first.path))
        ),
    );
    page.note("No files are deleted, and a copy comes back if a scan finds it again.");
    Some(())
}

pub fn forget_question(current: &Value, change: &Value) -> Option<String> {
    Some(format!(
        "Take {} on {} off the list? No files are deleted, and it comes back if a scan finds it again.",
        one_line(change["path"].as_str()?),
        one_line(current["name"].as_str()?)
    ))
}

pub fn started(page: &mut Page, applied: &str, answer: &Value, input: &Value) -> Option<()> {
    if applied == "ForgetCopy" {
        page.title("Took it off the list. No files were deleted.");
        return Some(());
    }
    page.title(match applied {
        "Archive" => "Started moving it to the Archive.",
        "Unarchive" => "Started moving it out of the Archive.",
        "Trash" => "Started moving it to the Trash.",
        _ => "Started putting it back.",
    });
    page.hint(
        "See how it went with",
        format!(
            "fleetfrog actions batch --target {}",
            answer["batchId"].as_str()?
        ),
    );
    match applied {
        "Archive" => page.hint(
            "Put it back with",
            format!(
                "fleetfrog actions unarchive --target {}",
                shell_word(typed(input, "target"))
            ),
        ),
        "Trash" => page.hint("Put it back with", "fleetfrog actions restore"),
        _ => {}
    }
    Some(())
}

pub fn shared(page: &mut Page, current: &Value, selection: Option<&Value>) -> Option<String> {
    for copy in current.as_array()? {
        if let Some(id) = copy["id"].as_str() {
            if selection.is_some_and(|change| change["id"] != id) {
                continue;
            }
            page.heading(format!(
                "{} on {}",
                one_line(copy["originalPath"].as_str()?),
                one_line(copy["sourceMachine"].as_str()?)
            ));
            page.prose(
                2,
                Tone::Plain,
                &format!(
                    "{} · {}",
                    when(page, read(&copy["archivedAt"])),
                    bytes(copy["storedBytes"].as_f64()?)
                ),
                None,
            );
            if let Some(path) = selection
                .and_then(|s| s["path"].as_str())
                .or_else(|| copy["path"].as_str())
            {
                page.prose(
                    2,
                    Tone::Plain,
                    &format!("Restore to {}", one_line(path)),
                    None,
                );
                if selection.is_none() {
                    page.hint(
                        "Restore with",
                        format!(
                            "fleetfrog actions run restore-archive --target {} id={id}",
                            copy["machineId"].as_str()?
                        ),
                    );
                }
            }
        } else if let Some(inspection) = copy["inspectionId"].as_str() {
            page.heading(one_line(copy["path"].as_str()?));
            page.prose(
                2,
                Tone::Plain,
                &format!(
                    "{} before, {} in {} to keep, plus a Git bundle.",
                    bytes(copy["beforeBytes"].as_f64()?),
                    bytes(copy["keptBytes"].as_f64()?),
                    counted(copy["files"].as_u64()?, "file", "files")
                ),
                None,
            );
            for (field, label) in [("excluded", "Leave out"), ("kept", "Local files to keep")] {
                let paths = copy[field].as_array()?;
                if !paths.is_empty() {
                    page.heading(label);
                }
                for path in paths {
                    page.line(2, &[cell(one_line(path.as_str()?))]);
                }
            }
            page.prose(0,Tone::Warning,"Anyone with access to the share can read the files. The original moves to Trash after verification.",None);
            if let Some(clones) = read::<BorrowingClones>(&copy["borrowingClones"]) {
                page.prose(
                    0,
                    Tone::Warning,
                    &one_line(&clones.breaking("archive")),
                    None,
                );
            }
            if selection.is_none() {
                page.hint(
                    "Archive with",
                    format!(
                        "fleetfrog actions run share-archive --target {}",
                        shell_word(inspection)
                    ),
                );
            }
        } else {
            page.line(
                0,
                &[
                    cell(copy["name"].as_str()?),
                    cell(copy["machineId"].as_str()?),
                ],
            );
        }
    }
    Some(if current[0]["id"].is_string() {
        "Restore a new copy and keep the archive?".into()
    } else {
        "Save to the shared archive and move the original to Trash?".into()
    })
}

pub fn archive_deletion(
    page: &mut Page,
    current: &Value,
    change: Option<&Value>,
) -> Option<String> {
    let entries = current.as_array()?;
    let selected: Vec<String> = match change {
        Some(change) => read(&change["ids"])?,
        None => Vec::new(),
    };
    let mut shown = 0;
    let mut first = None;
    for copy in entries {
        let id = copy["id"].as_str()?;
        if change.is_some() && !selected.iter().any(|chosen| chosen == id) {
            continue;
        }
        let title = format!(
            "{} on {}",
            one_line(copy["originalPath"].as_str()?),
            one_line(copy["sourceMachine"].as_str()?)
        );
        page.heading(&title);
        let saved = when(page, read(&copy["archivedAt"]));
        page.facts(
            2,
            &[&saved, &bytes(copy["storedBytes"].as_f64()?)],
            Some(id),
        );
        let matches: Vec<String> = read(&copy["matchingIds"])?;
        let others = matches
            .iter()
            .filter(|other| !selected.contains(other))
            .map(|other| one_line(other))
            .collect::<Vec<_>>();
        let note = if others.is_empty() {
            "No identical saved copy found".to_owned()
        } else {
            format!("{} had the same files when saved", others.join(", "))
        };
        page.prose(2, Tone::Plain, &note, None);
        let machines: Vec<String> = read(&copy["checkoutMachines"])?;
        if !machines.is_empty() {
            page.prose(
                2,
                Tone::Plain,
                &format!("Checked out on {}", one_line(&machines.join(", "))),
                None,
            );
        }
        if copy["deleting"] == true {
            page.prose(
                2,
                Tone::Warning,
                "Select this copy to finish deleting it",
                None,
            );
        }
        if let Some(reason) = copy["blocked"].as_str() {
            page.prose(2, Tone::Warning, &one_line(reason), None);
        } else if first.is_none() {
            first = Some((title, id, copy["machineId"].as_str()?));
        }
        shown += 1;
    }
    if change.is_none() {
        if let Some((_, id, machine)) = first {
            page.hint(
                "Ask to delete a saved copy with",
                format!(
                    "fleetfrog actions run delete-archive --target {} ids={}",
                    shell_word(machine),
                    shell_word(id)
                ),
            );
            page.note("To choose several, separate their IDs with commas.");
            page.note(ASKS);
        }
        return Some(String::new());
    }
    if shown == 0 || shown != selected.len() {
        return None;
    }
    page.prose(
        0,
        Tone::Warning,
        "This permanently deletes the selected saved copies and skips the Trash.",
        None,
    );
    page.gap();
    let target = if shown == 1 {
        first?.0
    } else {
        format!("these {shown} saved copies")
    };
    Some(format!("Ask to delete {target} for good? {ASKS}"))
}
