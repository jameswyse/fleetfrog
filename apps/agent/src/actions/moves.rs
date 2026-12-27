//! Moving a checkout with its linked worktrees, for archiving, unarchiving, trashing and
//! restoring.

use crate::git::{self, CheckoutLocation};
use crate::paths;
use crate::process::{CommandFailed, GitError};
use crate::protocol::{
    ActionOutcome, LinkedWorktree, MovedFolder, SkipReason, Worktree, WorktreeState, failed,
    skipped,
};
use crate::silent_drives::ask;

use super::Context;

/// Why the checkout can't leave its place as a whole, or None when it can: only a main checkout
/// whose Git directory is inside it.
pub fn movable_problem(location: &CheckoutLocation) -> Option<ActionOutcome> {
    if matches!(location.worktree, Worktree::Linked { .. }) {
        return Some(skipped(SkipReason::IsWorktree));
    }

    (location.common_directory != paths::join(&location.path, ".git")).then(|| {
        failed("This checkout keeps its Git directory elsewhere, so it can't move safely.")
    })
}

/// Whether something is already at the path.
pub fn exists(target: &str) -> bool {
    std::fs::symlink_metadata(target).is_ok()
}

enum MoveResult {
    Moved,
    /// Something is already at the destination, so nothing moved.
    Taken,
    Failed(String),
}

/// Moves a checkout's folder, creating the folders above its new place. The move is a rename, so
/// it happens at once or not at all, and only within one disk.
fn move_folder(moved: &MovedFolder) -> MoveResult {
    if exists(&moved.to) {
        return MoveResult::Taken;
    }

    let result = std::fs::create_dir_all(paths::dirname(&moved.to))
        .and_then(|()| std::fs::rename(&moved.from, &moved.to));

    match result {
        Ok(()) => MoveResult::Moved,
        Err(error) if error.raw_os_error() == Some(libc::EXDEV) => MoveResult::Failed(format!(
            "{} is on a different disk from {}, and FleetFrog only moves checkouts within one disk.",
            moved.to, moved.from
        )),
        Err(error) => MoveResult::Failed(format!(
            "Couldn't move {} to {}: Error: {error}",
            moved.from, moved.to
        )),
    }
}

pub struct CheckoutMove {
    pub main: MovedFolder,
    pub separate: Vec<MovedFolder>,
    links: Vec<WorktreeLink>,
}

struct WorktreeLink {
    path: String,
    id: String,
    pointer: String,
    registration: String,
}

fn read_link_file(path: &std::path::Path) -> Option<String> {
    if !std::fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

impl WorktreeLink {
    fn read(path: String, common: &str) -> Option<Self> {
        let file = std::path::Path::new(&path).join(".git");
        let pointer = read_link_file(&file)?;
        let target = std::path::Path::new(&path)
            .join(pointer.trim_end().strip_prefix("gitdir: ")?)
            .canonicalize()
            .ok()?;
        if target.parent()? != std::fs::canonicalize(paths::join(common, "worktrees")).ok()? {
            return None;
        }
        let registration = read_link_file(&target.join("gitdir"))?;
        if target.join(registration.trim_end()).canonicalize().ok()? != file.canonicalize().ok()? {
            return None;
        }
        Some(Self {
            registration,
            path,
            id: target.file_name()?.to_str()?.to_owned(),
            pointer,
        })
    }

    fn unchanged(&self, path: &str, main: &str) -> bool {
        let back = std::path::Path::new(main)
            .join(".git/worktrees")
            .join(&self.id)
            .join("gitdir");
        read_link_file(&back).as_ref() == Some(&self.registration)
            && read_link_file(&std::path::Path::new(path).join(".git")).as_ref()
                == Some(&self.pointer)
    }

    fn relink(&self, main: &MovedFolder, moved: &[MovedFolder]) -> std::io::Result<()> {
        let path = std::iter::once(main)
            .chain(moved)
            .find(|folder| paths::is_within(&self.path, &folder.from))
            .map(|folder| paths::resolve(&folder.to, &paths::relative(&folder.from, &self.path)))
            .unwrap_or_else(|| self.path.clone());
        let file = paths::join(&path, ".git");
        if !self.unchanged(&path, &main.to) {
            return Err(std::io::Error::other(
                "The worktree link changed during the move.",
            ));
        }
        let directory = paths::join(&paths::join(&main.to, ".git/worktrees"), &self.id);
        let registration = if self.registration.starts_with('/') {
            file.clone()
        } else {
            paths::relative(&directory, &file)
        };
        replace_link(
            &paths::join(&directory, "gitdir"),
            &format!("{registration}\n"),
        )?;
        let target = if self.pointer.starts_with("gitdir: /") {
            directory
        } else {
            paths::relative(&path, &directory)
        };
        replace_link(&file, &format!("gitdir: {target}\n"))
    }
}

fn replace_link(file: &str, contents: &str) -> std::io::Result<()> {
    use std::io::Write;
    let temporary = format!("{file}.lock");
    let mut lock = std::fs::File::create_new(&temporary)?;
    let result = lock
        .write_all(contents.as_bytes())
        .and_then(|()| std::fs::rename(&temporary, file));
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum WhenTaken {
    Refuse,
    Number,
}

/// Whether either path is the other or inside it.
fn overlaps(left: &str, right: &str) -> bool {
    paths::is_within(left, right) || paths::is_within(right, left)
}

/// The first of `target`, `target-2`, `target-3` and so on that nothing is at and that doesn't
/// overlap a place already chosen.
fn free_place(target: &str, chosen: &[String]) -> String {
    (1..)
        .map(|number| {
            if number == 1 {
                target.to_string()
            } else {
                format!("{target}-{number}")
            }
        })
        .find(|candidate| {
            !chosen.iter().any(|other| overlaps(candidate, other)) && !exists(candidate)
        })
        .expect("some numbered place is free")
}

/// Where a folder can go, or the refusal when it can't go where it was meant to.
fn place(target: &str, chosen: &[String], when_taken: WhenTaken) -> Result<String, ActionOutcome> {
    let parent = paths::resolve_existing(&paths::dirname(target)).map_err(|error| {
        failed(format!(
            "Check the destination folder for {target}. {error}"
        ))
    })?;
    let target = paths::join(&parent, &paths::basename(target));
    if let Some(clash) = chosen.iter().find(|other| match when_taken {
        WhenTaken::Refuse => overlaps(&target, other),
        WhenTaken::Number => target != other.as_str() && paths::is_within(&target, other),
    }) {
        return Err(skipped(SkipReason::DestinationsClash {
            path: clash.clone(),
        }));
    }

    if when_taken == WhenTaken::Number {
        return Ok(free_place(&target, chosen));
    }

    if exists(&target) {
        Err(skipped(SkipReason::DestinationTaken { path: target }))
    } else {
        Ok(target)
    }
}

pub async fn plan_checkout_move(
    path: &str,
    common_directory: &str,
    destination: &str,
    worktree_destination: impl FnMut(&str) -> Option<String>,
    when_taken: WhenTaken,
) -> Result<Result<CheckoutMove, ActionOutcome>, GitError> {
    let linked = git::read_linked_worktrees(path, common_directory).await?;
    let inventory = crate::checkout_disks::Inventory::load()
        .await
        .map_err(GitError::Failed)?;
    for (known, checkout) in inventory.saved_checkouts() {
        if known == path
            || checkout.common() != common_directory
            || linked
                .iter()
                .any(|tree| tree.path == *known && tree.state == WorktreeState::Present)
        {
            continue;
        }
        let worktree = known.clone();
        let common = common_directory.to_owned();
        if ask(known, move || git::try_links_back(&worktree, &common))
            .await
            .flatten()
            .map_err(CommandFailed::from)?
        {
            return Ok(Err(failed(format!(
                "The worktree at {known} still uses this checkout. From the main checkout, run `{}` before moving it.",
                git::repair_command(known)
            ))));
        }
    }

    plan_with_worktrees(
        path,
        common_directory,
        linked,
        destination,
        worktree_destination,
        when_taken,
    )
    .await
}

pub(super) async fn plan_with_worktrees(
    path: &str,
    common_directory: &str,
    linked: Vec<LinkedWorktree>,
    destination: &str,
    mut worktree_destination: impl FnMut(&str) -> Option<String>,
    when_taken: WhenTaken,
) -> Result<Result<CheckoutMove, ActionOutcome>, GitError> {
    let wanted = linked
        .iter()
        .filter(|tree| tree.state == WorktreeState::Present)
        .filter(|tree| !paths::is_within(&tree.path, path))
        .filter_map(|tree| {
            Some(MovedFolder {
                from: tree.path.clone(),
                to: worktree_destination(&tree.path)?,
            })
        })
        .collect();
    let main = MovedFolder {
        from: path.to_string(),
        to: destination.to_string(),
    };
    let common = common_directory.to_string();

    ask(destination, move || {
        place_folders(main, &common, &linked, wanted, when_taken)
    })
    .await
    .map_err(CommandFailed::from)?
}

fn place_folders(
    main: MovedFolder,
    common_directory: &str,
    linked: &[LinkedWorktree],
    mut wanted: Vec<MovedFolder>,
    when_taken: WhenTaken,
) -> Result<Result<CheckoutMove, ActionOutcome>, GitError> {
    let mut links = Vec::new();

    for worktree in linked
        .iter()
        .filter(|tree| tree.state == WorktreeState::Present)
    {
        let Some(link) = WorktreeLink::read(worktree.path.clone(), common_directory) else {
            return Ok(Err(skipped(SkipReason::ChangedSinceInspection)));
        };
        links.push(link);
    }
    git::check_broken_worktrees(&main.from, linked)?;
    wanted.sort_by_key(|folder| folder.from.len());

    let main = match place(&main.to, &[], when_taken) {
        Ok(to) => MovedFolder { to, ..main },
        Err(refused) => return Ok(Err(refused)),
    };
    let mut chosen = vec![main.to.clone()];
    let mut separate = Vec::<MovedFolder>::new();

    for MovedFolder { from, to } in wanted {
        if separate
            .iter()
            .any(|parent| paths::is_within(&from, &parent.from))
        {
            continue;
        }
        match place(&to, &chosen, when_taken) {
            Ok(placed) => {
                chosen.push(placed.clone());
                separate.push(MovedFolder { from, to: placed });
            }
            Err(refused) => return Ok(Err(refused)),
        }
    }

    Ok(Ok(CheckoutMove {
        main,
        links,
        separate,
    }))
}

pub struct MovedCheckout {
    pub worktrees: Vec<MovedFolder>,
    pub problem: Option<ActionOutcome>,
}

pub async fn perform_checkout_move(
    planned: &CheckoutMove,
    context: &Context<'_>,
) -> Result<MovedCheckout, ActionOutcome> {
    if planned
        .links
        .iter()
        .any(|link| !link.unchanged(&link.path, &planned.main.from))
    {
        return Err(skipped(SkipReason::ChangedSinceInspection));
    }
    let destinations = std::iter::once(&planned.main)
        .chain(&planned.separate)
        .map(|folder| folder.to.as_str())
        .collect::<Vec<_>>();
    if !crate::checkout_disks::destinations_available(&destinations).await {
        return Err(failed(crate::silent_drives::NOT_ANSWERING));
    }
    if let Some(target) = context.cleanup {
        if !planned.links.is_empty() {
            return Err(failed("Remove the linked worktrees first."));
        }
        if let Err(error) = target.before_move(&planned.main.from, context.cancel).await {
            return Err(match error {
                crate::process::GitError::Failed(message) => failed(message),
                crate::process::GitError::Interrupted => failed("Clean up was interrupted."),
            });
        }
    }
    match move_folder(&planned.main) {
        MoveResult::Moved => {}
        MoveResult::Taken => {
            return Err(skipped(SkipReason::DestinationTaken {
                path: planned.main.to.clone(),
            }));
        }
        MoveResult::Failed(message) => return Err(failed(message)),
    }

    context.output.write(&format!(
        "Moved {} to {}\n",
        planned.main.from, planned.main.to
    ));

    let mut moved = Vec::new();
    let mut problems = Vec::new();

    for worktree in &planned.separate {
        if planned.links.iter().any(|link| {
            paths::is_within(&link.path, &worktree.from)
                && !link.unchanged(&link.path, &planned.main.to)
        }) {
            problems.push(format!("The Git link at {} changed.", worktree.from));
            continue;
        }
        match move_folder(worktree) {
            MoveResult::Moved => {
                moved.push(worktree.clone());
                context
                    .output
                    .write(&format!("Moved {} to {}\n", worktree.from, worktree.to));
            }
            MoveResult::Taken => problems.push(format!(
                "The worktree stayed at {} because {} is occupied.",
                worktree.from, worktree.to
            )),
            MoveResult::Failed(message) => problems.push(format!(
                "The worktree stayed at {}. {message}",
                worktree.from
            )),
        }
    }

    for link in &planned.links {
        if let Err(error) = link.relink(&planned.main, &moved) {
            problems.push(format!(
                "Check the Git link for the worktree from {}. {error}",
                link.path
            ));
        }
    }
    let problem = (!problems.is_empty()).then(|| {
        failed(format!(
            "The checkout moved to {}. {}",
            planned.main.to,
            problems.join(" ")
        ))
    });
    Ok(MovedCheckout {
        worktrees: moved,
        problem,
    })
}
