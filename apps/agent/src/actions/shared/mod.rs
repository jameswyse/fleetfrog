mod bundle;
mod delete;
pub use delete::delete;
mod files;

use std::fs::{self, File};
use std::io::{self, Read};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{archive::Folders, trash::random_uuid};
use crate::checkout_disks::Mounts;
use crate::disks::free_bytes_at;
use crate::git::{self, CheckoutLocation};
use crate::process::GitError;
use crate::protocol::{
    ActionOutcome, ActionResult, Head, InspectionResult, Placement, TrashedCheckout, failed,
    succeeded,
};
use crate::time::Utc;
use crate::{config, paths, store};
use bundle::git;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub before_bytes: u64,
    pub kept_bytes: u64,
    pub files: u64,
    pub excluded: Vec<String>,
    pub kept: Vec<String>,
    pub fingerprint: String,
    #[serde(skip)]
    pub files_hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    pub share: String,
    pub original_path: String,
    pub archived_at: Utc,
    pub review: Review,
    pub files_hash: String,
    pub bundle_hash: String,
    pub stored_bytes: u64,
}

const OFFLINE: &str =
    "The shared archive is offline. Mount it at ~/FleetFrog Archive and try again.";
const CHANGED: &str = "This copy changed. Review it again before archiving.";

fn share(home: &str) -> io::Result<(PathBuf, String)> {
    let root = Path::new(home)
        .join("FleetFrog Archive")
        .canonicalize()
        .map_err(|_| io::Error::other(OFFLINE))?;
    let mut marker = String::new();
    File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(root.join(".fleetfrog-archive"))
        .and_then(|f| f.take(64).read_to_string(&mut marker))
        .map_err(|_| io::Error::other(OFFLINE))?;
    if !config::is_uuid(marker.trim()) {
        return Err(io::Error::other(OFFLINE));
    }
    Ok((root, marker.trim().to_owned()))
}

pub async fn inspect(home: String, source: Option<CheckoutLocation>) -> InspectionResult {
    let result = crate::silent_drives::ask("shared archive", move || share(&home)).await;
    let Ok(Ok((root, id))) = result else {
        return InspectionResult::Failed {
            message: OFFLINE.into(),
        };
    };
    let Some(location) = source else {
        return InspectionResult::SharedArchive {
            share: id,
            review: None,
        };
    };
    if let Err(message) = supported(&location).await {
        return InspectionResult::Failed { message };
    }
    let path = PathBuf::from(location.path);
    if root.starts_with(&path) || path.starts_with(root) {
        return InspectionResult::Failed {
            message: "Choose a shared archive outside this copy.".into(),
        };
    }
    let marker = id.clone();
    match tokio::task::spawn_blocking(move || files::pack(&path, &marker, io::sink())).await {
        Ok(Ok(review)) => InspectionResult::SharedArchive {
            share: id,
            review: Some(review),
        },
        Ok(Err(error)) => InspectionResult::Failed {
            message: error.to_string(),
        },
        Err(_) => InspectionResult::Failed {
            message: "Couldn't check this copy. Try again.".into(),
        },
    }
}

async fn supported(location: &CheckoutLocation) -> Result<(), String> {
    if location.placement != Placement::Repositories
        || super::moves::movable_problem(location).is_some()
    {
        return Err("Choose a main checkout with its own Git directory.".into());
    }
    if let Some(point) = Mounts::read().await?.mounted_under(&location.path) {
        return Err(format!("Unmount {point} before archiving this copy."));
    }
    Ok(())
}

struct Stage(PathBuf);

impl Stage {
    fn prepare(
        parent: &Path,
        review: &Review,
        copies: u64,
        available: impl FnOnce(&Path) -> Option<u64>,
    ) -> io::Result<Self> {
        let free = available(parent).ok_or_else(|| {
            io::Error::other(format!(
                "Couldn't check free space on the disk holding {}.",
                parent.display()
            ))
        })?;
        let overhead = review.files.saturating_mul(4096 + 1024);
        let needed = review
            .kept_bytes
            .saturating_mul(copies)
            .saturating_add(overhead);
        if free < needed {
            return Err(io::Error::other(format!(
                "The disk holding {} needs {} MB of free space. It has {} MB free.",
                parent.display(),
                needed.div_ceil(1_000_000),
                free / 1_000_000,
            )));
        }
        Self::new(parent)
    }

    fn new(parent: &Path) -> io::Result<Self> {
        let path = parent.join(format!(".fleetfrog-{}", random_uuid()));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct PendingArchive<'a> {
    published: bool,
    directory: &'a Path,
    home: &'a str,
    marker: &'a str,
}

impl Drop for PendingArchive<'_> {
    fn drop(&mut self) {
        if self.published
            || !self
                .directory
                .join("archive.json")
                .try_exists()
                .is_ok_and(|present| !present)
            || !share(self.home).is_ok_and(|(root, marker)| {
                marker == self.marker && self.directory.parent() == Some(root.as_path())
            })
        {
            return;
        }
        for name in ["files.tar", "history.bundle"] {
            let _ = fs::remove_file(self.directory.join(name));
        }
        let _ = fs::remove_dir(self.directory);
    }
}

fn save(home: &str, path: &str, fingerprint: &str) -> io::Result<Record> {
    save_with(home, path, fingerprint, free_bytes_at, files::copy)
}

fn save_with(
    home: &str,
    path: &str,
    fingerprint: &str,
    available: impl FnOnce(&Path) -> Option<u64>,
    mut copy: impl FnMut(&Path, &Path) -> io::Result<String>,
) -> io::Result<Record> {
    let source = Path::new(path);
    let (root, marker) = share(home)?;
    if root.starts_with(source) || source.starts_with(&root) {
        return Err(io::Error::other(
            "Choose a shared archive outside this copy.",
        ));
    }
    let parent = source
        .parent()
        .ok_or_else(|| io::Error::other("Choose a checkout below a repo folder."))?;
    let plan = files::pack(source, &marker, io::sink())?;
    if plan.fingerprint != fingerprint {
        return Err(io::Error::other(CHANGED));
    }
    let stage = Stage::prepare(parent, &plan, 3, available)?;
    let tar = stage.0.join("files.tar");
    let bundle = stage.0.join("history.bundle");
    let mut file = File::create_new(&tar)?;
    let review = files::pack(source, &marker, &mut file)?;
    file.sync_all()?;
    drop(file);
    if review.fingerprint != fingerprint {
        return Err(io::Error::other(CHANGED));
    }
    let checkout = Stage::new(&stage.0)?;
    files::unpack(&tar, &checkout.0)?;
    let format = bundle::create(&checkout.0, &bundle)?;
    drop(checkout);
    bundle::verify(&bundle, &Stage::new(&stage.0)?.0, &format)?;
    let id = random_uuid();
    let directory = root.join(&id);
    if share(home)? != (root.clone(), marker.clone()) {
        return Err(io::Error::other(OFFLINE));
    }
    fs::create_dir(&directory)?;
    let mut pending = PendingArchive {
        published: false,
        directory: &directory,
        home,
        marker: &marker,
    };
    let packed = directory.join("files.tar");
    let history = directory.join("history.bundle");
    let stored_bytes = tar.metadata()?.len() + bundle.metadata()?.len();
    let files_hash = copy(&tar, &packed)?;
    fs::remove_file(tar)?;
    let bundle_hash = copy(&bundle, &history)?;
    drop(stage);
    if files_hash != review.files_hash
        || files::checksum(&packed)? != files_hash
        || files::checksum(&history)? != bundle_hash
    {
        return Err(io::Error::other(
            "The shared copy didn't match. Check the drive and try again.",
        ));
    }
    let record = Record {
        id,
        share: marker.clone(),
        original_path: path.to_owned(),
        archived_at: Utc::now(),
        review,
        files_hash,
        bundle_hash,
        stored_bytes,
    };
    if share(home)? != (root, marker.clone())
        || files::pack(source, &marker, io::sink())? != record.review
    {
        return Err(io::Error::other(CHANGED));
    }
    let manifest = directory.join("archive.json");
    let bytes = serde_json::to_vec(&record)?;
    crate::files::replace_private(
        manifest.to_str().ok_or_else(|| io::Error::other(OFFLINE))?,
        &bytes,
    )?;
    if !files::matches_manifest(&manifest, &bytes)? {
        return Err(io::Error::other(
            "Couldn't verify the archive record. Check the drive.",
        ));
    }
    pending.published = true;
    Ok(record)
}

fn hold_copy(home: &str, record: &Record) -> io::Result<File> {
    let (root, marker) = share(home)?;
    if marker != record.share || !config::is_uuid(&record.id) {
        return Err(io::Error::other(OFFLINE));
    }
    let path = root.join(&record.id).join("archive.json");
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if let Err(std::fs::TryLockError::WouldBlock) = file.try_lock_shared() {
        return Err(io::Error::other("This saved copy is in use. Try again."));
    }
    Ok(file)
}

pub async fn archive(
    location: &CheckoutLocation,
    home: String,
    fingerprint: String,
    trash: String,
    register: impl AsyncFnOnce(Record) -> bool,
) -> Result<ActionOutcome, GitError> {
    supported(location).await.map_err(GitError::Failed)?;
    super::cleanup::check_idle(location).await?;
    let status = git::read_git_status(location).await?;
    let path = location.path.clone();
    let mounted = home.clone();
    let saved = tokio::task::spawn_blocking(move || {
        let record = save(&mounted, &path, &fingerprint)?;
        hold_copy(&mounted, &record).map(|lock| (record, lock))
    })
    .await;
    let (record, lock) = match saved {
        Ok(Ok(record)) => record,
        Ok(Err(error)) => return Ok(failed(error.to_string())),
        Err(_) => return Ok(failed("The agent stopped while saving the shared archive.")),
    };
    if !register(record.clone()).await {
        return Ok(failed(
            "The hub couldn't confirm the archive. The original is still in place.",
        ));
    }
    super::cleanup::check_idle(location).await?;
    let item = TrashedCheckout {
        id: random_uuid(),
        original_path: location.path.clone(),
        identity: location.identity.clone(),
        directory_name: location.directory_name.clone(),
        branch: match status.head {
            Head::Detached { .. } => None,
            head => head.name().map(String::from),
        },
        last_commit: status.last_commit,
        trashed_at: Utc::now(),
        size_bytes: record.review.before_bytes,
        worktrees: vec![],
    };
    let result = tokio::task::spawn_blocking(move || {
        let _lock = lock;
        let (root, marker) = share(&home)?;
        if marker != record.share
            || !files::matches_manifest(
                &root.join(&record.id).join("archive.json"),
                &serde_json::to_vec(&record)?,
            )?
        {
            return Err(io::Error::other(OFFLINE));
        }
        let index = trash;
        let trash = store::trash_for(&index, &item.original_path, &item.id)?;
        store::write_indexed_trash(&index, &trash, &item, Some(&record))?;
        let destination = store::item_checkout_path(&trash, &item.id);
        let pending = Path::new(&store::item_directory(&trash, &item.id)).join("verifying");
        File::create_new(&pending)?.sync_all()?;
        if let Err(error) = rename(Path::new(&item.original_path), Path::new(&destination)) {
            fs::remove_file(pending)?;
            store::forget_trash_item(&trash, &item.id);
            store::forget_disk(&index, &item.id);
            return Err(error);
        }
        if files::pack(Path::new(&destination), &record.share, io::sink())
            .as_ref()
            .ok()
            != Some(&record.review)
            || !files::matches_manifest(
                &root.join(&record.id).join("archive.json"),
                &serde_json::to_vec(&record)?,
            )
            .unwrap_or(false)
        {
            rename(Path::new(&destination), Path::new(&item.original_path)).map_err(|_| {
                io::Error::other("The copy changed. Restore the original from Trash.")
            })?;
            fs::remove_file(pending)?;
            store::forget_trash_item(&trash, &item.id);
            store::forget_disk(&index, &item.id);
            return Err(io::Error::other(CHANGED));
        }
        fs::remove_file(pending)?;
        Ok(record)
    })
    .await;
    Ok(match result {
        Ok(Ok(record)) => succeeded(ActionResult::SharedArchived {
            record: Box::new(record),
        }),
        Ok(Err(error)) => failed(error.to_string()),
        Err(_) => failed("Check Trash for the original before trying again."),
    })
}

pub async fn check_before_purge(
    home: String,
    record: Record,
    original: Option<String>,
) -> Result<File, String> {
    check_with_output(home, record, original, io::sink()).await
}

async fn check_with_output(
    home: String,
    record: Record,
    original: Option<String>,
    output: impl io::Write + Send + 'static,
) -> Result<File, String> {
    tokio::task::spawn_blocking(move || {
        let guard = hold_copy(&home, &record)?;
        let (root, marker) = share(&home)?;
        if record.share != marker || !config::is_uuid(&record.id) {
            return Err(io::Error::other(OFFLINE));
        }
        let source = root.join(&record.id);
        let manifest = source.join("archive.json");
        let expected = serde_json::to_vec(&record)?;
        if !files::matches_manifest(&manifest, &expected)?
            || files::checksum(&source.join("files.tar"))? != record.files_hash
            || files::checksum(&source.join("history.bundle"))? != record.bundle_hash
        {
            return Err(io::Error::other(
                "The shared archive changed. Restore the original from Trash.",
            ));
        }
        if let Some(path) = original
            && files::pack(Path::new(&path), &record.share, output)?.fingerprint
                != record.review.fingerprint
        {
            return Err(io::Error::other(
                "The copy in Trash changed. Restore it before archiving it again.",
            ));
        }
        if share(&home)? != (root, marker) || !files::matches_manifest(&manifest, &expected)? {
            return Err(io::Error::other("The shared archive changed. Restore the original from Trash."));
        }
        Ok(guard)
    })
    .await
    .map_err(|_| "The archive check was interrupted.".to_owned())?
    .map_err(|e| if e.kind() == io::ErrorKind::NotFound {
        "The saved copy is missing. To delete the original, restore it from Trash, move it back to Trash, then empty Trash.".to_owned()
    } else {
        format!("Couldn't check the shared archive. {e}")
    })
}

fn rename(from: &Path, to: &Path) -> io::Result<()> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    Ok(renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE)?)
}

fn restore_files(
    home: &str,
    folders: &Folders,
    target: &str,
    record: &Record,
    available: impl FnOnce(&Path) -> Option<u64>,
) -> io::Result<String> {
    let (root, marker) = share(home)?;
    if marker != record.share || !config::is_uuid(&record.id) {
        return Err(io::Error::other(OFFLINE));
    }
    let paths::DestinationCheck::Valid { path, root: folder } = paths::check_clone_destination(
        target,
        home,
        &folders.roots,
        folders.archive_folder.as_deref(),
    ) else {
        return Err(io::Error::other(
            "Choose a folder inside a repository folder.",
        ));
    };
    let folder = paths::expand_home(&folder, home);
    if let Some(problem) = super::git_actions::clone_destination_problem(
        &path,
        &folder,
        home,
        folders.archive_folder.as_deref(),
        None,
    )? {
        return Err(io::Error::other(problem));
    }
    let target = Path::new(&path);
    let parent = target
        .parent()
        .ok_or_else(|| io::Error::other("Choose a repository folder."))?
        .canonicalize()?;
    if parent != fs::canonicalize(&folder)? {
        return Err(io::Error::other(
            "Restore directly inside a repository folder.",
        ));
    }
    if parent.starts_with(&root) {
        return Err(io::Error::other(
            "Choose a repo folder outside the archive.",
        ));
    }
    let stage = Stage::prepare(&parent, &record.review, 2, available)?;
    let _lock = hold_copy(home, record)?;
    let source = root.join(&record.id);
    let tar = stage.0.join("files.tar");
    if !files::matches_manifest(&source.join("archive.json"), &serde_json::to_vec(record)?)?
        || files::copy(&source.join("files.tar"), &tar)? != record.files_hash
        || files::checksum(&source.join("history.bundle"))? != record.bundle_hash
    {
        return Err(io::Error::other(
            "The archive has changed. Check the files on the share.",
        ));
    }
    let checkout = Stage::new(&stage.0)?;
    let modes = files::unpack(&tar, &checkout.0)?;
    fs::remove_file(tar)?;
    git(
        &checkout.0,
        &["fsck", "--connectivity-only", "--no-progress"],
    )?;
    let ignore_case = if checkout.0.join(".git/head").exists() {
        "true"
    } else {
        "false"
    };
    git(
        &checkout.0,
        &["config", "--local", "core.ignorecase", ignore_case],
    )?;
    for (path, mode) in modes.into_iter().rev() {
        fs::set_permissions(path, mode)?;
    }
    if share(home)? != (root, marker)
        || !files::matches_manifest(&source.join("archive.json"), &serde_json::to_vec(record)?)?
    {
        return Err(io::Error::other(
            "This saved copy changed. Refresh the archive and try again.",
        ));
    }
    rename(&checkout.0, &parent.join(target.file_name().unwrap()))?;
    Ok(path)
}

pub async fn restore(
    home: String,
    folders: Folders,
    target: String,
    record: Record,
) -> Result<ActionOutcome, GitError> {
    Ok(
        match tokio::task::spawn_blocking(move || {
            restore_files(&home, &folders, &target, &record, free_bytes_at)
        })
        .await
        {
            Ok(Ok(path)) => succeeded(ActionResult::Unarchived {
                path,
                worktrees: vec![],
            }),
            Ok(Err(error)) => failed(error.to_string()),
            Err(_) => failed("The agent stopped while restoring. Check the destination."),
        },
    )
}

#[cfg(test)]
mod tests;
