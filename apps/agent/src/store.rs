//! Records kept beside checkouts: where an archived checkout came from, and what is in the trash.

use serde::{Deserialize, Serialize};

use crate::files::replace_private;
use crate::git::CheckoutLocation;
use crate::paths;
use crate::protocol::{Placement, TrashedCheckout, Worktree};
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

fn migrate_record<T: serde::de::DeserializeOwned>(path: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt, fchown};

    let Ok(original) = std::fs::File::open(path) else {
        return Ok(());
    };
    let Ok(before) = std::io::read_to_string(&original) else {
        return Ok(());
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&before) else {
        return Ok(());
    };
    let Some(fields) = value.as_object_mut() else {
        return Ok(());
    };
    if fields.contains_key("worktrees") {
        return Ok(());
    }
    fields.insert("worktrees".into(), serde_json::json!([]));
    if T::deserialize(&value).is_err() {
        return Ok(());
    }

    original.lock()?;
    match std::fs::read_to_string(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
        Ok(current) if current != before => return Ok(()),
        Ok(_) => {}
    }
    let metadata = original.metadata()?;
    let staged = format!("{path}.{}.tmp", crate::actions::trash::random_uuid());
    let mut file = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&staged)?;
    let result = (|| {
        writeln!(file, "{value}")?;
        fchown(&file, Some(metadata.uid()), Some(metadata.gid()))?;
        file.set_permissions(std::fs::Permissions::from_mode(metadata.mode() & 0o777))?;
        file.sync_all()?;
        std::fs::rename(&staged, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(staged);
    }
    result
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
pub fn archived_placement(location: &CheckoutLocation) -> Result<Placement, String> {
    migrate_record::<ArchiveRecord>(&record_path(&location.common_directory))
        .map_err(|error| format!("Couldn't upgrade the archive record: {error}"))?;
    Ok(match read_archive_record(&location.common_directory) {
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
    })
}

/// Where this machine keeps trashed checkouts: application data in the home directory, which is
/// normally on the same disk as the repositories, so moving a checkout there is a rename.
pub fn default_trash_directory() -> String {
    if cfg!(target_os = "macos") {
        paths::join(
            &paths::home(),
            "Library/Application Support/FleetFrog/Trash",
        )
    } else {
        paths::join(
            &paths::env("XDG_DATA_HOME")
                .unwrap_or_else(|| paths::join(&paths::home(), ".local/share")),
            "fleetfrog/trash",
        )
    }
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
    use std::os::unix::fs::DirBuilderExt;

    let json = serde_json::to_string(item).expect("trash items encode as JSON");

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
pub fn read_trash_item(trash: &str, id: &str) -> Result<Option<TrashedCheckout>, String> {
    let path = item_record_path(trash, id);
    migrate_record::<TrashedCheckout>(&path)
        .map_err(|error| format!("Couldn't upgrade the trash item: {error}"))?;
    Ok(read_record(path))
}

/// Where an item's checkout moves when its deletion begins.
fn item_deleting_path(trash: &str, id: &str) -> String {
    paths::join(&item_directory(trash, id), "deleting")
}

/// Whether deleting the item for good began and stopped partway.
pub fn deletion_began(trash: &str, id: &str) -> bool {
    std::fs::symlink_metadata(item_deleting_path(trash, id)).is_ok()
}

/// Deletes the item's folder and everything in it. The checkout that marks the deletion as begun
/// goes after its worktrees and the record goes last, so an item that couldn't be deleted whole
/// stays in the trash, where deleting it again finishes the work.
pub async fn remove_trash_item(trash: &str, id: &str) -> Result<(), String> {
    let failed = |error| format!("Couldn't remove it from the trash: Error: {error}");
    let directory = item_directory(trash, id);
    let deleting = item_deleting_path(trash, id);

    if !deletion_began(trash, id) {
        std::fs::rename(item_checkout_path(trash, id), &deleting).map_err(failed)?;
    }

    for path in [paths::join(&directory, "worktrees"), deleting, directory] {
        remove_tree(path).await.map_err(failed)?;
    }

    Ok(())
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
        if entry.file_type().is_ok_and(|kind| kind.is_dir())
            && let Some(item) = read_trash_item(trash, &entry.file_name().to_string_lossy())?
        {
            items.push(item);
        }
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.trashed_at));
    Ok(items)
}

/// Deletes a file or folder with everything in it, as `rm -rf` does, without following symbolic
/// links. A path that is already gone counts as removed.
pub async fn remove_tree(path: String) -> std::io::Result<()> {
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

#[cfg(test)]
mod tests {
    use crate::test_support::Sandbox;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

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
        assert!(
            super::read_record::<super::TrashedCheckout>(super::item_record_path(&trash, id))
                .is_none()
        );
        let interrupted = home.path(&format!("{id}/item.json.{}.tmp", std::process::id()));
        fs::write(&interrupted, "partial").unwrap();
        let items = super::list_trash(&trash).unwrap();
        assert_eq!(items.len(), 1);
        let item = super::read_trash_item(&trash, id).unwrap().unwrap();
        assert_eq!(items[0], item);
        assert_eq!(item.original_path, "/projects/shop");
        assert_eq!(item.identity.key(), "remote:github.com/acme/shop");
        assert!(item.worktrees.is_empty());
        let saved = fs::read(home.path(&format!("{id}/item.json"))).unwrap();
        super::forget_trash_item(&trash, id);
        assert!(super::list_trash(&trash).unwrap().is_empty());
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&saved).unwrap()["worktrees"],
            serde_json::json!([])
        );
    }

    #[test]
    fn upgrades_archive_records_once_and_preserves_unknown_fields() {
        let home = Sandbox::new();
        let path = home.path("fleetfrog-archive.json");
        let mut original = serde_json::json!({
            "originalPath": "/src/shop",
            "archivedAt": "2026-09-27T04:05:00.000Z",
            "extra": "preserved"
        });
        fs::write(&path, original.to_string()).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(super::read_archive_record(&home.path("")).is_none());
        super::migrate_record::<super::ArchiveRecord>(&path).unwrap();
        let record = super::read_archive_record(&home.path("")).unwrap();
        assert_eq!(record.original_path, "/src/shop");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o644
        );
        original["worktrees"] = serde_json::json!([]);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&path).unwrap()).unwrap(),
            original
        );
        original["worktrees"] =
            serde_json::json!([{"originalPath":"/src/work","archivedPath":"/archive/work"}]);
        fs::write(&path, original.to_string()).unwrap();
        super::migrate_record::<super::ArchiveRecord>(&path).unwrap();
        assert_eq!(
            super::read_archive_record(&home.path(""))
                .unwrap()
                .worktrees[0]
                .original_path,
            "/src/work"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), original.to_string());
    }
}
