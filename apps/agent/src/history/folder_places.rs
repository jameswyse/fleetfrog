use std::path::Path;

use super::origin::managed_worktree;
use crate::git::git_file_target;
use crate::paths;
use crate::silent_drives::{Silent, answered};

const MOST_PLACES: usize = 64;

fn configured_worktree(git_directory: &str) -> Option<String> {
    let config = std::fs::read_to_string(paths::join(git_directory, "config")).ok()?;

    config.lines().find_map(|line| {
        let (key, value) = line.split_once('=')?;

        key.trim()
            .eq_ignore_ascii_case("worktree")
            .then(|| paths::resolve(git_directory, value.trim().trim_matches('"')))
    })
}

fn main_checkout(git_directory: &str) -> Option<String> {
    let (common, name) = git_directory.rsplit_once("/worktrees/")?;

    if name.contains('/') {
        return None;
    }

    Some(
        configured_worktree(common)
            .unwrap_or_else(|| common.strip_suffix("/.git").unwrap_or(common).to_string()),
    )
}

fn linked_places(checkout: &str, folder: &str) -> Option<Vec<String>> {
    let target = git_file_target(checkout)?
        .into_os_string()
        .into_string()
        .ok()?;
    let target = paths::normalize(&target);
    let git_directory = paths::resolve_existing(&target).unwrap_or(target);
    let in_main = main_checkout(&git_directory)
        .map(|main| paths::join(&main, &paths::relative(checkout, folder)));

    Some([git_directory].into_iter().chain(in_main).collect())
}

fn is_forgotten_worktree(folder: &str) -> bool {
    managed_worktree(folder)
        .is_some_and(|worktree| !Path::new(&worktree.path).join(".git").exists())
}

pub fn places_of(folder: &str) -> Result<Option<Vec<String>>, Silent> {
    let folder = paths::resolve("/", folder);
    let Some(resolved) = answered(paths::resolve_existing(&folder))? else {
        return Ok(None);
    };

    if is_forgotten_worktree(&folder) || is_forgotten_worktree(&resolved) {
        return Ok(None);
    }

    let mut places = Vec::new();
    let mut unfollowed = vec![resolved];

    while let Some(place) = unfollowed.pop() {
        if places.contains(&place) {
            continue;
        }
        if places.len() == MOST_PLACES {
            return Ok(None);
        }

        for checkout in Path::new(&place).ancestors().filter_map(Path::to_str) {
            unfollowed.extend(linked_places(checkout, &place).into_iter().flatten());
        }

        places.push(place);
    }

    places.push(folder);

    Ok(Some(places))
}
