use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::counted;
use super::{inspections, read, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::{Value, json};

const SCANNED: &str = "This is from the last scan, which leaves some out if there are many.";
const ASKS: &str = "Nothing changes until you approve it.";
const OTHERS: &str = "Add --json to see what to give for the others.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    machine_id: String,
    machine: String,
    path: String,
    #[serde(alias = "message")]
    name: String,
    sha: Option<String>,
    blocked: Option<String>,
    committed_at: Option<Utc>,
    #[serde(default)]
    is_default: bool,
    #[serde(default)]
    standing: String,
    #[serde(default)]
    commits_only_here: u64,
}

fn short(sha: &str) -> &str {
    sha.get(..7).unwrap_or(sha)
}

impl Item {
    fn commit(&self) -> &str {
        short(self.sha.as_deref().unwrap_or_default())
    }

    fn place(&self) -> String {
        format!("{} on {}", self.path, self.machine)
    }

    fn in_full(&self) -> String {
        one_line(&format!(
            "{} ({}) in {}",
            self.name,
            self.commit(),
            self.place()
        ))
    }

    fn label(&self) -> String {
        if self.commits_only_here > 0 {
            format!("{} ({})", self.name, self.only_here())
        } else if self.standing.is_empty() && self.sha.is_some() {
            format!("{} ({})", self.name, self.commit())
        } else {
            self.name.clone()
        }
    }

    fn only_here(&self) -> String {
        format!(
            "only here: {}",
            counted(self.commits_only_here, "commit", "commits")
        )
    }

    fn work(&self) -> Cell {
        let work = match self.standing.as_str() {
            "Merged" => "merged".into(),
            "MergedPullRequest" => "pull request merged".into(),
            "Pushed" => "on the remote".into(),
            _ => self.only_here(),
        };
        let work = if self.is_default {
            format!("default branch, {work}")
        } else {
            work
        };
        if self.standing == "LocalOnly" {
            cell(work).tone(Tone::Warning)
        } else {
            cell(work)
        }
    }

    fn chosen(&self, area: &str) -> Value {
        let mut chosen = json!({"machineId": self.machine_id, "path": self.path, "sha": self.sha});
        if area == "delete-branches" {
            chosen["name"] = json!(self.name);
        }
        chosen
    }
}

fn kept(page: &mut Page, title: &str, items: &[&Item]) {
    if items.is_empty() {
        return;
    }
    page.heading(title);
    let mut reasons: Vec<(String, &str, Vec<String>)> = Vec::new();
    for item in items {
        let place = item.place();
        let reason = item.blocked.as_deref().unwrap_or_default();
        match reasons
            .iter_mut()
            .find(|(at, why, _)| *at == place && *why == reason)
        {
            Some((.., names)) => names.push(item.label()),
            None => reasons.push((place, reason, vec![item.label()])),
        }
    }
    for (place, reason, names) in reasons {
        page.prose(0, Tone::Plain, &one_line(&names.join(", ")), None);
        page.prose(
            2,
            Tone::Quiet,
            &one_line(&format!("{place}: {reason}")),
            None,
        );
    }
}

pub fn list(page: &mut Page, current: &Value, area: &str, input: &Value) -> Option<()> {
    let items: Vec<Item> = read(current)?;
    let branches = area == "delete-branches";
    let (ready, blocked): (Vec<&Item>, Vec<&Item>) =
        items.iter().partition(|item| item.blocked.is_none());
    if !ready.is_empty() {
        let rows: Vec<Vec<Cell>> = ready
            .iter()
            .map(|item| {
                vec![
                    cell(&item.name).strong(),
                    if branches {
                        item.work()
                    } else {
                        cell(item.commit()).quiet()
                    },
                    cell(when(page, item.committed_at)).quiet(),
                    cell(&item.machine),
                    cell(&item.path).quiet(),
                ]
            })
            .collect();
        page.table(
            0,
            &[
                column(if branches { "BRANCH" } else { "STASH" }).shrinks_to(14),
                column(if branches { "ITS WORK" } else { "COMMIT" }).shrinks_to(14),
                column(if branches { "LAST COMMIT" } else { "" }).optional(),
                column("MACHINE").shrinks_to(10),
                column("FOLDER").shrinks_to(14).keeps_end(),
            ],
            &rows,
        );
    }
    kept(
        page,
        if branches {
            "Branches that stay"
        } else {
            "Can't drop"
        },
        &blocked,
    );
    page.note(SCANNED);
    let Some(item) = ready
        .iter()
        .find(|item| item.standing != "LocalOnly" && !item.is_default)
        .or(ready.first())
    else {
        return Some(());
    };
    let (verb, field) = if branches {
        ("Delete", "branches")
    } else {
        ("Drop", "stashes")
    };
    page.hint(
        &format!("{verb} {} with", item.in_full()),
        format!(
            "fleetfrog actions run {area} --target {} {}",
            shell_word(typed(input, "target")),
            shell_word(&format!("{field}={}", json!([item.chosen(area)])))
        ),
    );
    if ready.len() > 1 {
        page.note(OTHERS);
    }
    Some(())
}

pub fn question(page: &mut Page, current: &Value, area: &str, change: &Value) -> Option<String> {
    let branches = area == "delete-branches";
    let field = if branches { "branches" } else { "stashes" };
    let chosen = change[field].as_array()?;
    let mut items: Vec<Item> = read(current)?;
    items.retain(|item| chosen.contains(&item.chosen(area)));
    let (verb, one, many) = if branches {
        ("Delete", "branch", "branches")
    } else {
        ("Drop", "stash", "stashes")
    };
    if items.is_empty() || items.len() != chosen.len() {
        return None;
    }
    let several = items.len() > 1;
    for item in &items {
        if several {
            page.prose(0, Tone::Plain, &item.in_full(), None);
        }
        let indent = if several { 2 } else { 0 };
        if item.is_default {
            page.prose(indent, Tone::Warning, "This is the default branch.", None);
        }
        if item.commits_only_here > 0 {
            page.prose(
                indent,
                Tone::Warning,
                &format!(
                    "{} only on {}.",
                    counted(item.commits_only_here, "commit is", "commits are"),
                    one_line(&item.machine)
                ),
                None,
            );
        }
    }
    page.gap();
    Some(match &items[..] {
        [item] => format!(
            "{verb} the {one} {}? It goes to the Trash there.",
            item.in_full()
        ),
        _ => format!(
            "{verb} these {} {many}? They go to the Trash on their machine.",
            items.len()
        ),
    })
}

fn worktree_contents(page: &mut Page, current: &Value, discards: bool) -> Option<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Worktree {
        repository_path: String,
        branch: Option<String>,
        sha: Option<String>,
        unreachable_commits: u64,
        blocked: Option<String>,
        changed_files: u64,
        untracked_files: u64,
        ignored: Ignored,
    }
    #[derive(Deserialize)]
    struct Ignored {
        total: u64,
    }
    let tree: Worktree = read(current)?;
    inspections::place(page, current)?;
    inspections::contents(page, read(&inspections::with_counts(current)?)?);
    inspections::name_all(page, current)?;
    page.gap();
    if let Some(reason) = &tree.blocked {
        page.prose(0, Tone::Warning, &one_line(reason), None);
        if let Some(branch) = &tree.branch {
            let branch = format!("It's on the branch {branch} of {}.", tree.repository_path);
            page.prose(0, Tone::Plain, &one_line(&branch), None);
        }
        return Some(());
    }
    let goes = if current["missing"].is_null() {
        "Its folder is deleted, with anything that tools rebuild."
    } else {
        "This only removes Git's record of it."
    };
    let commit = short(tree.sha.as_deref().unwrap_or_default());
    let kept = match (&tree.branch, tree.unreachable_commits) {
        (Some(branch), _) => format!("The branch {branch} stays in {}.", tree.repository_path),
        (None, 0) => format!(
            "It isn't on a branch. Its commit {commit} stays in {}.",
            tree.repository_path
        ),
        (None, commits) => format!(
            "It isn't on a branch. {} to the Trash as a branch, up to {commit}.",
            counted(commits, "commit goes", "commits go")
        ),
    };
    page.prose(0, Tone::Plain, &one_line(&format!("{goes} {kept}")), None);
    if tree.changed_files + tree.untracked_files > 0 {
        let changes = if discards {
            "Its changes go to the Trash."
        } else {
            "Its changes go to a new stash in the repo."
        };
        page.prose(0, Tone::Plain, changes, None);
    }
    if tree.ignored.total > 0 {
        page.prose(
            0,
            Tone::Warning,
            "Its ignored files are deleted for good.",
            None,
        );
    }
    page.prose(
        0,
        Tone::Quiet,
        "Commits it left behind earlier, such as on another detached HEAD, aren't saved.",
        None,
    );
    Some(())
}

pub fn worktree(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    worktree_contents(page, current, false)?;
    if current["blocked"].is_null() {
        let asks = current["needsApproval"] == true;
        page.hint(
            if asks {
                "Ask to remove it with"
            } else {
                "Remove it with"
            },
            format!(
                "fleetfrog actions run remove-worktree --target {}",
                shell_word(typed(input, "target"))
            ),
        );
        if asks {
            page.note(ASKS);
        }
    }
    Some(())
}

pub fn worktree_question(page: &mut Page, current: &Value, change: &Value) -> Option<String> {
    worktree_contents(page, current, change["changes"] == "Discard")?;
    page.gap();
    let tree = format!(
        "the worktree {} on {}",
        one_line(current["path"].as_str()?),
        one_line(current["name"].as_str()?)
    );
    Some(if current["needsApproval"] == true {
        format!("Ask to remove {tree}? {ASKS}")
    } else {
        format!("Remove {tree}?")
    })
}

pub fn started(page: &mut Page, applied: &str, answer: &Value, input: &Value) -> Option<()> {
    page.title(match applied {
        "DeleteBranches" => "Started moving branches to the Trash.",
        "DropStashes" => "Started moving stashes to the Trash.",
        _ => "Started removing the worktree.",
    });
    page.hint(
        "See how it went with",
        format!(
            "fleetfrog actions batch --target {}",
            answer["batchId"].as_str()?
        ),
    );
    if applied == "RemoveWorktree" {
        page.note("To get it back, run git worktree add with its path and branch, or with --detach, its path and its commit if it had no branch.");
    } else {
        page.hint(
            "Put them back with",
            format!(
                "fleetfrog actions restore --target {}",
                shell_word(typed(input, "target"))
            ),
        );
    }
    Some(())
}
