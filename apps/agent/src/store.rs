//! Records kept beside checkouts: where an archived checkout came from, and what is in the trash.

use serde::{Deserialize, Serialize};

use crate::checkout_disks::Mounts;
use crate::files::replace_private;
use crate::git::CheckoutLocation;
use crate::paths;
use crate::protocol::{Placement, TrashedCheckout, Worktree};
use crate::silent_drives::{NOT_ANSWERING, ask};
use crate::time::Utc;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArchivedWorktree {
    pub original_path: String,
    pub archived_path: String,
}

/// Where FleetFrog moved an archived checkout from, kept in its Git directory so it travels with
/// the checkout and never shows up as a change.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveRecord {
    pub original_path: String,
    pub archived_at: Utc,
    #[serde(default)]
    pub worktrees: Vec<ArchivedWorktree>,
}

fn record_path(common_directory: &str) -> String {
    paths::join(common_directory, "fleetfrog-archive.json")
}

/// Saves the record, returning why it couldn't be saved.
pub fn write_archive_record(common_directory: &str, record: &ArchiveRecord) -> Result<(), String> {
    let json = serde_json::to_string(record).expect("archive records encode as JSON");

    replace_private(
        &record_path(common_directory),
        format!("{json}\n").as_bytes(),
    )
    .map_err(|error| format!("Couldn't record where the checkout came from: Error: {error}"))
}

/// Removes the record if there is one. A checkout without one is simply not archived.
pub fn remove_archive_record(common_directory: &str) {
    let _ = std::fs::remove_file(record_path(common_directory));
}

fn read_record<T: serde::de::DeserializeOwned>(path: String) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// The checkout's record, or None for one put in the archive by hand.
pub fn read_archive_record(common_directory: &str) -> Option<ArchiveRecord> {
    read_record(record_path(common_directory))
}

/// How an archived checkout came to be there, from its clone's record. A linked worktree has its
/// own original path in the record. One put in the archive by hand has no record.
pub fn archived_placement(location: &CheckoutLocation) -> Placement {
    match read_archive_record(&location.common_directory) {
        None => Placement::Archive {
            original_path: None,
            archived_at: None,
        },
        Some(record) => Placement::Archive {
            original_path: match location.worktree {
                Worktree::Main => Some(record.original_path),
                Worktree::Linked { .. } => record
                    .worktrees
                    .into_iter()
                    .find(|worktree| worktree.archived_path == location.path)
                    .map(|worktree| worktree.original_path),
            },
            archived_at: Some(record.archived_at),
        },
    }
}

pub fn data_directory() -> String {
    if cfg!(target_os = "macos") {
        paths::join(&paths::home(), "Library/Application Support/FleetFrog")
    } else {
        paths::join(
            &paths::env("XDG_DATA_HOME")
                .unwrap_or_else(|| paths::join(&paths::home(), ".local/share")),
            "fleetfrog",
        )
    }
}

/// Where this machine keeps trashed checkouts: application data in the home directory, which is
/// normally on the same disk as the repositories, so moving a checkout there is a rename.
pub fn default_trash_directory() -> String {
    paths::join(
        &data_directory(),
        if cfg!(target_os = "macos") {
            "Trash"
        } else {
            "trash"
        },
    )
}

/// The folder holding one trashed checkout: its record, the checkout itself, and any linked
/// worktrees trashed with it.
pub fn item_directory(trash: &str, id: &str) -> String {
    paths::join(trash, id)
}

pub fn item_checkout_path(trash: &str, id: &str) -> String {
    paths::join(&item_directory(trash, id), "checkout")
}

pub fn item_worktree_path(trash: &str, id: &str, name: &str) -> String {
    paths::join(&paths::join(&item_directory(trash, id), "worktrees"), name)
}

fn item_record_path(trash: &str, id: &str) -> String {
    paths::join(&item_directory(trash, id), "item.json")
}

/// Creates the item's folder and saves its record, returning why that failed.
pub fn write_trash_item(trash: &str, item: &TrashedCheckout) -> Result<(), String> {
    write_trash_entry(trash, item, None)
}

#[derive(Serialize, Deserialize)]
struct TrashEntry {
    #[serde(flatten)]
    item: TrashedCheckout,
    #[serde(skip_serializing_if = "Option::is_none")]
    archive: Option<crate::actions::shared::Record>,
}

pub fn archived_copy(
    trash: &str,
    id: &str,
) -> std::io::Result<Option<crate::actions::shared::Record>> {
    let entry: TrashEntry = serde_json::from_slice(&std::fs::read(item_record_path(trash, id))?)?;
    Ok(entry.archive)
}

fn write_trash_entry(
    trash: &str,
    item: &TrashedCheckout,
    archive: Option<&crate::actions::shared::Record>,
) -> Result<(), String> {
    use std::os::unix::fs::DirBuilderExt;
    let json = serde_json::to_string(&TrashEntry {
        item: item.clone(),
        archive: archive.cloned(),
    })
    .expect("trash items encode as JSON");

    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(item_directory(trash, &item.id))
        .and_then(|()| {
            replace_private(
                &item_record_path(trash, &item.id),
                format!("{json}\n").as_bytes(),
            )
        })
        .map_err(|error| format!("Couldn't prepare the trash: Error: {error}"))
}

/// The item's record, or None when it isn't in the trash.
pub fn read_trash_item(trash: &str, id: &str) -> Option<TrashedCheckout> {
    read_record(item_record_path(trash, id))
}

/// Where an item's checkout moves when its deletion begins.
fn item_deleting_path(trash: &str, id: &str) -> String {
    paths::join(&item_directory(trash, id), "deleting")
}

/// Whether deleting the item for good began and stopped partway.
pub fn deletion_began(trash: &str, id: &str) -> bool {
    std::fs::symlink_metadata(item_deleting_path(trash, id)).is_ok()
}

fn trash_entries(directory: &str) -> std::io::Result<std::fs::ReadDir> {
    if !std::fs::symlink_metadata(directory)?.is_dir() {
        return Err(std::io::ErrorKind::NotADirectory.into());
    }
    std::fs::read_dir(directory)
}

pub fn only_trash_metadata_remains(trash: &str, id: &str) -> bool {
    let Ok(entries) = trash_entries(&item_directory(trash, id)) else {
        return false;
    };
    let mut found_record = false;
    for entry in entries {
        let Ok(entry) = entry else {
            return false;
        };
        if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            return false;
        }
        if entry.file_name() == "item.json" {
            found_record = true;
        } else if entry.file_name() != ".DS_Store" {
            return false;
        }
    }
    found_record
}

/// Deletes the item's folder and everything in it. The checkout that marks the deletion as begun
/// goes after its worktrees and the record goes last, so an item that couldn't be deleted whole
/// stays in the trash, where deleting it again finishes the work.
pub async fn remove_trash_item(
    trash: &str,
    id: &str,
    checked_checkout: Option<&str>,
) -> Result<(), String> {
    let failed = |error| format!("Couldn't remove it from the trash: Error: {error}");
    let directory = item_directory(trash, id);
    let deleting = item_deleting_path(trash, id);

    if let Some(checkout) = checked_checkout {
        std::fs::rename(checkout, &deleting).map_err(failed)?;
    }

    if checked_checkout.is_some() || deletion_began(trash, id) {
        for entry in trash_entries(&directory).map_err(failed)? {
            let entry = entry.map_err(failed)?;
            if entry.file_name() != "item.json" && entry.file_name() != "deleting" {
                remove_tree(entry.path()).await.map_err(failed)?;
            }
        }
        remove_tree(deleting).await.map_err(failed)?;
    }

    if !only_trash_metadata_remains(trash, id) {
        return Err(format!(
            "Check the files left in {directory} before emptying the trash again."
        ));
    }
    if let Err(error) = std::fs::remove_file(paths::join(&directory, ".DS_Store"))
        && error.kind() != std::io::ErrorKind::NotFound
    {
        return Err(failed(error));
    }
    std::fs::remove_file(item_record_path(trash, id)).map_err(failed)?;
    std::fs::remove_dir(directory).map_err(failed)
}

/// Removes the item's record and whatever folders are left empty after a restore. Anything still
/// in them, such as a worktree that couldn't move back, stays in place.
pub fn forget_trash_item(trash: &str, id: &str) {
    let _ = std::fs::remove_file(item_record_path(trash, id));
    let _ = std::fs::remove_dir(paths::join(&item_directory(trash, id), "worktrees"));
    let _ = std::fs::remove_dir(item_directory(trash, id));
}

/// Everything in the trash, newest first. Folders without a readable record are left out.
pub fn list_trash(trash: &str) -> Result<Vec<TrashedCheckout>, String> {
    let entries = match std::fs::read_dir(trash) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Couldn't list the trash: {error}")),
    };
    let mut items = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| format!("Couldn't list the trash: {error}"))?;
        if entry.file_type().is_ok_and(|kind| kind.is_file())
            && entry.file_name().to_string_lossy().ends_with(".disk")
            && let Some(disk) =
                read_record::<DiskTrash>(entry.path().to_string_lossy().into_owned())
        {
            items.push(disk.item);
        }
        if entry.file_type().is_ok_and(|kind| kind.is_dir())
            && let Some(item) = read_trash_item(trash, &entry.file_name().to_string_lossy())
        {
            items.push(item);
        }
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.trashed_at));
    Ok(items)
}

/// Deletes a file or folder with everything in it, as `rm -rf` does, without following symbolic
/// links. A path that is already gone counts as removed.
pub async fn remove_tree(path: impl Into<std::path::PathBuf>) -> std::io::Result<()> {
    let path = path.into();
    let place = path
        .to_str()
        .ok_or_else(|| std::io::Error::other("The folder's path isn't UTF-8."))?
        .to_owned();
    let found = path.clone();
    let is_folder = ask(&place, move || {
        std::fs::symlink_metadata(found).is_ok_and(|found| found.is_dir())
    })
    .await
    .map_err(|_| std::io::Error::other(NOT_ANSWERING))?;

    if is_folder {
        Mounts::refuse_under(&place)
            .await
            .map_err(std::io::Error::other)?;
    }
    tokio::task::spawn_blocking(move || {
        let result = match std::fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
            Ok(found) if found.is_dir() => std::fs::remove_dir_all(&path),
            Ok(_) => std::fs::remove_file(&path),
        };

        match result {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    })
    .await
    .unwrap_or_else(|error| Err(std::io::Error::other(error)))
}

#[derive(Serialize, Deserialize)]
struct DiskTrash {
    root: String,
    item: TrashedCheckout,
}

fn disk_record(trash: &str, id: &str) -> String {
    paths::join(trash, &format!("{id}.disk"))
}

pub fn trash_for(trash: &str, original: &str, id: &str) -> std::io::Result<String> {
    use std::fs;
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(trash)?;
    if fs::metadata(trash)?.dev() == fs::metadata(original)?.dev() {
        return Ok(trash.into());
    }
    let root = paths::join(&paths::dirname(original), &format!(".fleetfrog-trash-{id}"));
    Ok(root)
}

pub fn write_indexed_trash(
    trash: &str,
    root: &str,
    item: &TrashedCheckout,
    archive: Option<&crate::actions::shared::Record>,
) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    if trash != root {
        std::fs::DirBuilder::new().mode(0o700).create(root)?;
    }
    write_trash_entry(root, item, archive).map_err(std::io::Error::other)?;
    if trash == root {
        return Ok(());
    }
    update_index(trash, root, item)
}

pub fn update_index(trash: &str, root: &str, item: &TrashedCheckout) -> std::io::Result<()> {
    let record = DiskTrash {
        root: root.to_owned(),
        item: item.clone(),
    };
    replace_private(&disk_record(trash, &item.id), &serde_json::to_vec(&record)?)?;
    Ok(())
}

pub fn trash_disk(trash: &str, id: &str) -> std::io::Result<String> {
    let path = disk_record(trash, id);
    let bytes = match std::fs::read(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(trash.into()),
        result => result?,
    };
    let disk: DiskTrash = serde_json::from_slice(&bytes)?;
    if !std::fs::symlink_metadata(&disk.root).is_ok_and(|m| m.is_dir())
        || !std::fs::symlink_metadata(item_directory(&disk.root, id)).is_ok_and(|m| m.is_dir())
        || !read_trash_item(&disk.root, id).is_some_and(|item| {
            item.id == disk.item.id
                && item.original_path == disk.item.original_path
                && item.identity == disk.item.identity
                && item.worktrees == disk.item.worktrees
        })
    {
        return Err(std::io::Error::other(
            "Reconnect the disk with the original copy in Trash.",
        ));
    }
    Ok(disk.root)
}

pub fn forget_disk(trash: &str, id: &str) {
    if let Some(disk) = read_record::<DiskTrash>(disk_record(trash, id)) {
        let _ = std::fs::remove_file(disk_record(trash, id));
        let _ = std::fs::remove_dir(disk.root);
    }
}

#[cfg(test)]
mod tests {
    use crate::test_support::Sandbox;
    use std::fs;

    #[test]
    fn unreadable_items_do_not_block_startup() {
        let home = Sandbox::new();
        fs::create_dir_all(home.path("broken/item.json")).unwrap();
        assert!(super::list_trash(&home.path("")).unwrap().is_empty());
    }

    #[test]
    fn an_inaccessible_trash_is_not_reported_as_empty() {
        let home = Sandbox::new();
        let trash = home.path("trash");
        assert!(super::list_trash(&trash).unwrap().is_empty());
        fs::write(&trash, "not a directory").unwrap();
        assert!(super::list_trash(&trash).is_err());
    }

    #[test]
    fn lists_and_reads_trash_saved_before_worktrees() {
        let home = Sandbox::new();
        let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
        fs::create_dir(home.path(id)).unwrap();
        fs::write(
            home.path(&format!("{id}/item.json")),
            r#"{
        "id":"0f8fad5b-d9cb-469f-a165-70867728950e",
        "originalPath":"/projects/shop", "directoryName":"shop",
        "identity":{"_tag":"Remote","host":"github.com","path":"acme/shop"},
        "branch":"main", "lastCommit":null,
        "trashedAt":"2026-09-27T04:05:00.000Z", "sizeBytes":4096
    }"#,
        )
        .unwrap();
        let trash = home.path("");
        let items = super::list_trash(&trash).unwrap();
        assert_eq!(items.len(), 1);
        let item = super::read_trash_item(&trash, id).unwrap();
        assert_eq!(items[0], item);
        assert_eq!(item.original_path, "/projects/shop");
        assert_eq!(item.identity.key(), "remote:github.com/acme/shop");
        assert!(item.worktrees.is_empty());
        super::forget_trash_item(&trash, id);
        assert!(super::list_trash(&trash).unwrap().is_empty());
    }
}
