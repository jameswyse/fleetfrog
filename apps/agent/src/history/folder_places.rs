use std::collections::BTreeSet;
use std::io::ErrorKind;
use std::path::Path;

use super::origin::managed_worktree;
use crate::git::read_git_file_target;
use crate::paths;
use crate::silent_drives::{Silent, answered};

const MOST_PLACES: usize = 64;

pub enum Places {
    Known(Vec<String>),
    Unclear,
    Forgotten,
}

enum MainCheckout {
    At(String),
    Unknown,
}

fn main_checkout_settings(common: &str) -> Result<Vec<String>, Silent> {
    ["config", "config.worktree"]
        .into_iter()
        .filter_map(|name| answered(std::fs::read_to_string(paths::join(common, name))).transpose())
        .collect()
}

fn setting<'a>(settings: &'a [String], name: &str) -> Option<&'a str> {
    settings
        .iter()
        .flat_map(|config| config.lines())
        .find_map(|line| {
            let (key, value) = line.split_once('=')?;

            key.trim()
                .eq_ignore_ascii_case(name)
                .then(|| value.trim().trim_matches('"'))
        })
}

fn holds_only_hidden_entries(folder: &str) -> Result<bool, Silent> {
    let entries = answered(Path::new(folder).read_dir())?;

    Ok(entries.is_some_and(|mut entries| {
        entries.all(|entry| {
            entry.is_ok_and(|entry| entry.file_name().as_encoded_bytes().starts_with(b"."))
        })
    }))
}

fn main_checkout(common: &str) -> Result<MainCheckout, Silent> {
    let around = common.strip_suffix("/.git");
    let settings = main_checkout_settings(common)?;

    if settings.is_empty() && around.is_none() {
        return Err(Silent);
    }

    if let Some(configured) = setting(&settings, "worktree") {
        return Ok(MainCheckout::At(paths::resolve(common, configured)));
    }

    let is_bare =
        setting(&settings, "bare").is_some_and(|value| value.eq_ignore_ascii_case("true"));

    Ok(match around {
        Some(folder) if is_bare || !holds_only_hidden_entries(folder)? => {
            MainCheckout::At(folder.to_string())
        }
        None if is_bare => MainCheckout::At(common.to_string()),
        _ => MainCheckout::Unknown,
    })
}

fn common_directory(git_directory: &str) -> Option<&str> {
    git_directory
        .rsplit_once("/worktrees/")
        .filter(|(_, name)| !name.contains('/'))
        .map(|(common, _)| common)
}

fn covers_main_checkouts(remembered: &BTreeSet<String>, found: &[String]) -> Result<bool, Silent> {
    for common in remembered
        .iter()
        .filter_map(|place| common_directory(place))
    {
        if answered(std::fs::metadata(paths::join(common, "HEAD")))?.is_none() {
            continue;
        }

        let is_covered = match main_checkout(common)? {
            MainCheckout::At(main) => remembered
                .iter()
                .chain(found)
                .any(|place| paths::is_within(place, &main)),
            MainCheckout::Unknown => false,
        };

        if !is_covered {
            return Ok(false);
        }
    }

    Ok(true)
}

pub fn places_of_remembered(
    folder: &str,
    remembered: &BTreeSet<String>,
    was_silent: bool,
) -> Result<Places, Silent> {
    if was_silent && answered(std::fs::metadata(folder))?.is_none() {
        return Err(Silent);
    }

    let places = places_of(folder)?;
    let found = match &places {
        Places::Known(found) => found.as_slice(),
        Places::Unclear | Places::Forgotten => &[],
    };

    Ok(if covers_main_checkouts(remembered, found)? {
        places
    } else {
        Places::Unclear
    })
}

fn linked_places(checkout: &str, folder: &str) -> Result<Option<Vec<String>>, Silent> {
    let Some(target) = read_git_file_target(checkout)?
        .and_then(|target| target.into_os_string().into_string().ok())
    else {
        return Ok(Some(Vec::new()));
    };
    let target = paths::normalize(&target);
    let git_directory = paths::resolve_existing(&target).unwrap_or(target);
    let in_main = match common_directory(&git_directory)
        .map(main_checkout)
        .transpose()?
    {
        Some(MainCheckout::Unknown) => return Ok(None),
        Some(MainCheckout::At(main)) => {
            Some(paths::join(&main, &paths::relative(checkout, folder)))
        }
        None => None,
    };

    Ok(Some([git_directory].into_iter().chain(in_main).collect()))
}

fn is_forgotten_worktree(folder: &str) -> bool {
    managed_worktree(folder)
        .is_some_and(|worktree| !Path::new(&worktree.path).join(".git").exists())
}

pub fn places_of(folder: &str) -> Result<Places, Silent> {
    if !folder.starts_with('/') {
        return Ok(Places::Unclear);
    }

    let recorded = folder;
    let folder = paths::resolve("/", recorded);
    let resolved = paths::resolve_existing(&folder).map_err(|_| Silent)?;
    let through_links = match paths::resolve_existing(recorded) {
        Ok(place) => place,
        Err(error) if error.kind() == ErrorKind::NotFound => resolved.clone(),
        Err(_) => return Err(Silent),
    };

    if [&folder, &resolved, &through_links]
        .into_iter()
        .any(|place| is_forgotten_worktree(place))
    {
        return Ok(Places::Forgotten);
    }

    let mut places = Vec::new();
    let mut unfollowed = vec![resolved, through_links];

    while let Some(place) = unfollowed.pop() {
        if places.contains(&place) {
            continue;
        }
        if places.len() == MOST_PLACES {
            return Ok(Places::Unclear);
        }

        for checkout in Path::new(&place).ancestors().filter_map(Path::to_str) {
            match linked_places(checkout, &place)? {
                Some(linked) => unfollowed.extend(linked),
                None => return Ok(Places::Unclear),
            }
        }

        places.push(place);
    }

    places.push(folder);

    Ok(Places::Known(places))
}
