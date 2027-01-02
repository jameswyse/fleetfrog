use std::os::unix::fs::MetadataExt;
use std::path::Path;

use crate::cancel::Cancel;
use crate::checkout_disks::Mounts;
use crate::git::{self, CheckoutLocation};
use crate::inspect::{is_cache, status_with_ignored, tracked_files_hidden_from_status};
use crate::process::{GitAction, GitError, run_git, run_git_action, run_tool_bytes};
use crate::protocol::{
    ActionOutcome, ActionResult, BuildFolder, CleanupTarget, Inspection, RemoteCheck, SkipReason,
    skipped, succeeded,
};
use crate::sha256_hex;

fn refuse(message: &str) -> GitError {
    GitError::Failed(message.into())
}

fn folder_id(location: &CheckoutLocation, measured_path: &str) -> Option<String> {
    let mut key = String::new();
    for (path, original) in [
        (&location.path, measured_path),
        (&location.git_directory, location.git_directory.as_str()),
        (
            &location.common_directory,
            location.common_directory.as_str(),
        ),
    ] {
        let info = std::fs::symlink_metadata(path).ok()?;
        if !info.is_dir() {
            return None;
        }
        key.push_str(&format!(
            "{original}\0{}:{}:{:?}\0",
            info.dev(),
            info.ino(),
            info.created().ok()
        ));
    }
    Some(sha256_hex(key.as_bytes()))
}

impl CleanupTarget {
    async fn read(path: &str, measured_path: &str) -> Option<(Self, CheckoutLocation)> {
        let (current, head, commit) = tokio::join!(
            git::locate_checkout(path),
            run_git(path, &["rev-parse", "--symbolic-full-name", "HEAD"]),
            run_git(path, &["rev-parse", "--verify", "HEAD"]),
        );
        let current = current?;
        if current.path != path {
            return None;
        }
        let branch = match head.ok()?.trim_end() {
            "HEAD" => None,
            name => Some(name.strip_prefix("refs/heads/")?.to_string()),
        };
        Some((
            Self {
                build_stamp: None,
                reviewed_ignored_stamp: None,
                repository_key: current.identity.key(),
                folder_id: folder_id(&current, measured_path)?,
                branch,
                commit: commit.ok()?.trim_end().to_string(),
            },
            current,
        ))
    }

    pub async fn measure(location: &CheckoutLocation) -> Option<Self> {
        let (target, current) = Self::read(&location.path, &location.path).await?;
        (current.identity == location.identity
            && current.git_directory == location.git_directory
            && current.common_directory == location.common_directory)
            .then_some(target)
    }

    pub async fn verify(&self, path: &str, common: &str) -> Result<CheckoutLocation, GitError> {
        let location = self.verify_location(path, common, path).await?;
        if location.common_directory == location.git_directory {
            check_remote_locations(path, common).await?;
        }
        check_files(
            path,
            FileCheck::Remove(self.reviewed_ignored_stamp.as_deref()),
        )
        .await?;
        Ok(location)
    }

    async fn verify_location(
        &self,
        path: &str,
        common: &str,
        measured_path: &str,
    ) -> Result<CheckoutLocation, GitError> {
        let changed = || {
            refuse("The folder or repository has changed since the disk scan. Measure it again.")
        };
        let (current, location) = Self::read(path, measured_path).await.ok_or_else(changed)?;
        if location.common_directory != common
            || current.repository_key != self.repository_key
            || current.folder_id != self.folder_id
        {
            return Err(changed());
        }
        if current.branch != self.branch || current.commit != self.commit {
            return Err(refuse(
                "The branch or commit has changed since the disk scan.",
            ));
        }
        Mounts::refuse_under(path).await.map_err(GitError::Failed)?;
        Ok(location)
    }
}

#[cfg(target_os = "linux")]
async fn in_use(path: &str) -> Option<bool> {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let root = path.to_owned();
    tokio::task::spawn_blocking(move || {
        let agent = std::fs::read_link("/proc/self").ok();
        let vanished_or_private = |error: &std::io::Error| {
            matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
            ) || error.raw_os_error() == Some(libc::ESRCH)
        };
        let inside = |link: &Path| match std::fs::read_link(link) {
            Ok(path) => Some(path.starts_with(&root)),
            Err(error) if vanished_or_private(&error) => Some(false),
            Err(_) => None,
        };
        for entry in std::fs::read_dir("/proc").ok()? {
            let entry = entry.ok()?;
            if !entry
                .file_name()
                .as_encoded_bytes()
                .iter()
                .all(u8::is_ascii_digit)
            {
                continue;
            }
            if inside(&entry.path().join("cwd"))? || inside(&entry.path().join("exe"))? {
                return Some(true);
            }
            match std::fs::read(entry.path().join("maps")) {
                Ok(maps) => {
                    for line in maps.split(|byte| *byte == b'\n') {
                        if let Some(start) = line.iter().position(|byte| *byte == b'/')
                            && Path::new(OsStr::from_bytes(&line[start..])).starts_with(&root)
                        {
                            return Some(true);
                        }
                    }
                }
                Err(error) if vanished_or_private(&error) => {}
                Err(_) => return None,
            }
            let files = match std::fs::read_dir(entry.path().join("fd")) {
                Ok(files) => files,
                Err(error) if vanished_or_private(&error) => continue,
                Err(_) => return None,
            };
            let agent_itself = agent.as_deref() == Some(Path::new(&entry.file_name()));
            for file in files {
                let descriptor = file.ok()?.path();
                let agents_open_folder = || {
                    agent_itself
                        && match std::fs::metadata(&descriptor) {
                            Ok(open) => open.is_dir(),
                            Err(closed) => closed.kind() == std::io::ErrorKind::NotFound,
                        }
                };
                if inside(&descriptor)? && !agents_open_folder() {
                    return Some(true);
                }
            }
        }
        Some(false)
    })
    .await
    .ok()?
}

#[cfg(target_os = "macos")]
async fn in_use(path: &str) -> Option<bool> {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let mut escaped = String::new();
    for byte in path.bytes() {
        match byte {
            b'\\' => escaped.push_str(r"\\"),
            0x20..=0x7e => escaped.push(char::from(byte)),
            0x80.. => escaped.push_str(&format!(r"\x{byte:02x}")),
            _ => return None,
        }
    }
    let agent = std::process::id().to_string();
    let output = run_tool_bytes("/usr/sbin/lsof", "/", &["-nP", "-F0ftn"])
        .await
        .ok()?;
    let mut readable = false;
    let mut agent_itself = false;
    let mut descriptor = false;
    let mut folder = false;
    for field in output.split(|b| *b == 0) {
        match field.strip_prefix(b"\n").unwrap_or(field).split_first() {
            Some((b'p', process)) => agent_itself = process == agent.as_bytes(),
            Some((b'f', opened_as)) => {
                descriptor = !opened_as.is_empty() && opened_as.iter().all(u8::is_ascii_digit);
                folder = false;
            }
            Some((b't', kind)) => folder = kind == b"DIR",
            Some((b'n', name)) if name.starts_with(b"/") => {
                readable = true;
                let agents_open_folder = agent_itself && descriptor && folder;
                if !agents_open_folder && Path::new(OsStr::from_bytes(name)).starts_with(&escaped) {
                    return Some(true);
                }
            }
            _ => {}
        }
    }
    readable.then_some(false)
}

async fn check_remote_locations(path: &str, common: &str) -> Result<(), GitError> {
    for remote in run_git(path, &["remote"]).await?.lines() {
        let url = run_git(path, &["remote", "get-url", "--", remote]).await?;
        let url = url.strip_suffix('\n').unwrap_or(&url);
        let unknown = || refuse("The agent couldn't check the location of a local remote.");
        let local = if url.starts_with("file://") {
            url::Url::parse(url)
                .ok()
                .and_then(|url| url.to_file_path().ok())
                .ok_or_else(unknown)?
        } else if url.split('/').next().is_some_and(|part| part.contains(':')) {
            continue;
        } else {
            Path::new(path).join(url)
        };
        let resolved = crate::silent_drives::ask(path, move || local.canonicalize().ok())
            .await
            .ok()
            .flatten()
            .ok_or_else(unknown)?;
        let remote_path = resolved.to_str().ok_or_else(unknown)?;
        let git_dir = run_git(
            remote_path,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .await
        .map_err(|_| unknown())?;
        let git_dir = Path::new(git_dir.trim_end_matches('\n'));
        let remote = git_dir.metadata().map_err(|_| unknown())?;
        let here = Path::new(common).metadata().map_err(|_| unknown())?;
        if resolved.starts_with(path)
            || git_dir.starts_with(path)
            || (here.dev(), here.ino()) == (remote.dev(), remote.ino())
        {
            return Err(refuse(
                "A remote points inside this checkout. Push the work to a separate repository first.",
            ));
        }
        let objects = git_dir
            .join("objects")
            .canonicalize()
            .map_err(|_| unknown())?;
        if objects.starts_with(path) {
            return Err(refuse(
                "A remote stores its Git objects inside this checkout.",
            ));
        }
        if objects
            .join("info/alternates")
            .try_exists()
            .map_err(|_| unknown())?
        {
            for source in crate::borrowed_objects::borrowed_from(remote_path).await? {
                let source = source.canonicalize().map_err(|_| unknown())?;
                if source.starts_with(path) {
                    return Err(refuse(
                        "A remote borrows Git objects from this checkout. Make an independent copy first.",
                    ));
                }
            }
        }
    }
    Ok(())
}

enum FileCheck<'a> {
    Builds,
    Remove(Option<&'a str>),
}

async fn check_files(path: &str, check: FileCheck<'_>) -> Result<Vec<String>, GitError> {
    let mut ignored = Vec::new();
    let mut other = Vec::new();
    let (status, hidden) = tokio::try_join!(
        status_with_ignored(path),
        tracked_files_hidden_from_status(path),
    )?;
    if let Some(file) = hidden.first() {
        return Err(GitError::Failed(format!(
            "Git hides changes to {}. Check it before removing this folder.",
            file.display()
        )));
    }
    for entry in status.split(|b| *b == 0).filter(|entry| !entry.is_empty()) {
        let Some(file) = entry.strip_prefix(b"!! ") else {
            return Err(refuse(
                "This folder has uncommitted changes or untracked files.",
            ));
        };
        let name = std::str::from_utf8(file)
            .map_err(|_| refuse("Git reported an unreadable filename."))?;
        if is_cache(name) {
            if let Some(folder) = name.strip_suffix('/') {
                ignored.push(folder.to_owned());
            }
        } else if let FileCheck::Remove(None) = check {
            return Err(GitError::Failed(format!(
                "This folder has {name}, which Git ignores. Save it before removing this folder."
            )));
        } else {
            other.push(std::path::PathBuf::from(name));
        }
    }
    if let FileCheck::Remove(Some(expected)) = check {
        let current = crate::inspect::saved_files_snapshot(path, other).await;
        if !current.complete || current.digest != expected {
            return Err(refuse(
                "Ignored files changed after review. Review this worktree again.",
            ));
        }
    }
    Ok(ignored)
}

pub(super) async fn clear_rebuildable(
    location: &CheckoutLocation,
    folders: &[BuildFolder],
    target: &CleanupTarget,
    context: &super::Context<'_>,
) -> Result<ActionOutcome, GitError> {
    let path = &location.path;
    let common = &location.common_directory;
    target.verify_location(path, common, path).await?;
    check_files(path, FileCheck::Builds).await?;
    let mut tracked = vec!["--literal-pathspecs", "ls-files", "-z", "--"];
    for folder in folders {
        let dir = Path::new(path).join(&folder.path);
        if !dir.starts_with(path) || dir.canonicalize().ok().as_ref() != Some(&dir) {
            return Ok(skipped(SkipReason::ChangedSinceInspection));
        }
        tracked.push(&folder.path);
    }
    if folders.is_empty() || !run_tool_bytes("git", path, &tracked).await?.is_empty() {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    }
    let repositories = crate::inspect::repository_paths(path).await?;
    if let Some(inner) = repositories.iter().find(|root| {
        folders
            .iter()
            .any(|folder| root.starts_with(Path::new(path).join(&folder.path)))
    }) {
        return Err(GitError::Failed(crate::inspect::nested_repository_problem(
            inner,
        )));
    }
    let Some(scan) = crate::disk_use::build_folders(path, repositories.into_iter().collect()).await
    else {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    };
    if scan != folders {
        return Ok(skipped(SkipReason::ChangedSinceInspection));
    }
    let current = target.verify_location(path, common, path).await?;
    check_idle(&current).await?;
    let mut check = crate::disk_use::recheck_build_folders();
    for folder in folders {
        let dir = Path::new(path).join(&folder.path);
        check = check
            .unchanged(path, std::slice::from_ref(folder))
            .await
            .filter(|_| dir.canonicalize().ok().as_ref() == Some(&dir))
            .ok_or_else(|| refuse("A build folder changed. Check which folders remain."))?;
        crate::store::remove_tree(&dir).await.map_err(|error| {
            GitError::Failed(format!(
                "Couldn't finish clearing {}. Check which files remain. {error}",
                folder.path
            ))
        })?;
        context.output.write(&format!("Cleared {}\n", folder.path));
    }
    Ok(succeeded(ActionResult::RebuildableCleared))
}

impl CleanupTarget {
    pub async fn before_removal(&self, path: &str, common: &str) -> Result<(), GitError> {
        let location = self.verify(path, common).await?;
        check_idle(&location).await
    }

    pub async fn remove_reviewed_worktree(
        &self,
        main: &str,
        path: &str,
        common: &str,
        context: &super::Context<'_>,
    ) -> Result<(), GitError> {
        let Some(scan) = crate::disk_use::build_folders(path, Default::default()).await else {
            return Err(refuse("Couldn't check the build files."));
        };
        if Some(&crate::disk_use::build_stamp(&scan)) != self.build_stamp.as_ref() {
            return Err(refuse(
                "Build files changed since the disk scan. Measure this folder again.",
            ));
        }
        self.before_removal(path, common).await?;
        let name = format!(".fleetfrog-removing-{}", crate::random_suffix());
        let staged = crate::paths::join(&crate::paths::dirname(path), &name);
        let move_tree =
            |from: &str, to: &str| GitAction::quiet(main, &["worktree", "move", from, to]);
        let result = async {
            run_git_action(move_tree(path, &staged), context.cancel).await?;
            let location = self.verify_location(&staged, common, path).await?;
            check_idle(&location).await?;
            #[cfg(target_os = "linux")]
            check_bind_mounts(staged.clone()).await?;
            if crate::disk_use::recheck_build_folders()
                .unchanged(&staged, &scan)
                .await
                .is_none()
            {
                return Err(refuse("Build files changed during the check. Measure this folder again."));
            }
            let check = FileCheck::Remove(self.reviewed_ignored_stamp.as_deref());
            for folder in check_files(&staged, check).await? {
                if scan.binary_search_by(|item| item.path.cmp(&folder)).is_err() {
                    return Err(GitError::Failed(format!(
                        "Couldn't verify {folder}. Check its contents before removing this worktree."
                    )));
                }
            }
            let remove = GitAction::new(main, &["worktree", "remove", &staged], context.output);
            run_git_action(remove, context.cancel).await
        }
        .await;
        if result.is_ok() || matches!(Path::new(&staged).try_exists(), Ok(false)) {
            return result;
        }
        if Path::new(path).symlink_metadata().is_err() {
            let _ = run_git_action(move_tree(&staged, path), &Cancel::new()).await;
        }
        let nested = crate::paths::join(path, &name);
        let kept = if Path::new(&nested).is_dir() {
            nested
        } else if Path::new(&staged).is_dir() {
            staged
        } else {
            return result;
        };
        Err(GitError::Failed(format!(
            "Couldn't restore this worktree. Check {kept} before trying again."
        )))
    }
}

#[cfg(target_os = "linux")]
async fn check_bind_mounts(path: String) -> Result<(), GitError> {
    let mounted = tokio::task::spawn_blocking(move || {
        let find_alias = crate::disks::checkout_aliases(Path::new(&path))?;
        let mut seen = std::collections::HashSet::new();
        for process in std::fs::read_dir("/proc").ok()? {
            let process = process.ok()?;
            if !process
                .file_name()
                .as_encoded_bytes()
                .iter()
                .all(u8::is_ascii_digit)
            {
                continue;
            }
            let namespace = process
                .path()
                .join("ns/mnt")
                .metadata()
                .ok()
                .map(|ns| ns.ino());
            if namespace.is_some_and(|id| seen.contains(&id)) {
                continue;
            }
            match std::fs::read(process.path().join("mountinfo")) {
                Ok(mounts) => {
                    seen.extend(namespace);
                    if let Some(point) = find_alias(&String::from_utf8_lossy(&mounts)) {
                        return Some(Some(point));
                    }
                }
                Err(err)
                    if matches!(
                        err.raw_os_error(),
                        Some(libc::ENOENT | libc::ESRCH | libc::EINVAL)
                    ) => {}
                Err(_) => return None,
            }
        }
        Some(None)
    })
    .await
    .ok()
    .flatten();
    match mounted {
        Some(None) => Ok(()),
        Some(Some(point)) => Err(GitError::Failed(format!(
            "Can't remove this worktree while {point} is mounted. Close the app that mounted it, or unmount it if you mounted it yourself."
        ))),
        None => Err(refuse(
            "The agent couldn't check whether this worktree is mounted elsewhere.",
        )),
    }
}

pub(super) async fn check_idle(location: &CheckoutLocation) -> Result<(), GitError> {
    let path = &location.path;
    if super::worktree::operation_in_progress(path, &location.git_directory)
        .await
        .is_some()
    {
        return Err(refuse("A Git operation is in progress in this folder."));
    }
    let folder = std::path::PathBuf::from(path);
    if tokio::task::spawn_blocking(move || crate::transfer::uses(&folder))
        .await
        .unwrap_or(true)
    {
        return Err(refuse(
            "A transfer is using this folder. Wait for it to finish or cancel it before trying again.",
        ));
    }
    match in_use(path).await {
        Some(false) => Ok(()),
        Some(true) => Err(refuse(
            "A process is using this folder. Close it before trying again.",
        )),
        None => Err(refuse(
            "The agent couldn't check for processes running in this folder.",
        )),
    }
}

pub(super) fn check_clone(inspection: &Inspection) -> Result<(), GitError> {
    if let Some(message) = &inspection.deletion_problem {
        return Err(GitError::Failed(message.clone()));
    }
    if inspection.linked_worktrees > 0 || inspection.broken_worktrees > 0 {
        return Err(refuse("Remove the linked worktrees first."));
    }
    if inspection.operation.is_some() {
        return Err(refuse("A Git operation is in progress in this folder."));
    }
    if inspection.stashes > 0 {
        return Err(refuse("This repository has stashes."));
    }
    if inspection.submodules > 0 {
        return Err(refuse("This repository has submodules."));
    }
    if inspection.remote != RemoteCheck::Fetched {
        return Err(refuse(
            "The agent couldn't confirm that the work is on a remote.",
        ));
    }
    if inspection.unpushed_commits > 0 || inspection.unpushed_tags > 0 {
        return Err(refuse("This repository has unpushed commits or tags."));
    }
    if inspection.changed_files > 0 || inspection.untracked_files > 0 {
        return Err(refuse(
            "This folder has uncommitted changes or untracked files.",
        ));
    }
    Ok(())
}

impl CleanupTarget {
    pub async fn before_move(
        &self,
        path: &str,
        cancel: &crate::cancel::Cancel,
    ) -> Result<(), GitError> {
        let common = crate::paths::join(path, ".git");
        let location = self.verify(path, &common).await?;
        let inspection =
            crate::inspect::inspect_checkout(&location, super::runner::inspection_fetch(), cancel)
                .await?;
        check_clone(&inspection)?;
        let linked = git::read_linked_worktrees(path, &common).await?;
        let contents = crate::inspect::checkout_contents(&location, &linked).await?;
        if let Some(problem) = contents.deletion_problem {
            return Err(GitError::Failed(problem));
        }
        if !linked.is_empty() || !inspection.fingerprint.starts_with(&contents.fingerprint) {
            return Err(refuse("This checkout changed during the check."));
        }
        self.before_removal(path, &common).await
    }
}

#[cfg(test)]
mod tests {
    use std::process::Stdio;

    use tokio::io::AsyncReadExt;

    use super::{check_idle, in_use};
    use crate::git::locate_checkout;
    use crate::process::GitError;
    use crate::test_support::{Sandbox, git};

    async fn checkout(path: &str) -> crate::git::CheckoutLocation {
        std::fs::create_dir_all(format!("{path}/assets")).unwrap();
        std::fs::write(format!("{path}/assets/plum.txt"), "plum").unwrap();
        git(path, &["init", "-q", "-b", "main"]).await;
        git(path, &["config", "user.name", "Fixture"]).await;
        git(path, &["config", "user.email", "fixture@example.com"]).await;
        git(path, &["add", "."]).await;
        git(path, &["commit", "-q", "-m", "Plant plums"]).await;
        locate_checkout(path).await.unwrap()
    }

    #[tokio::test]
    async fn a_checkout_stays_while_a_transfer_runs_beneath_it_and_can_go_once_it_ends() {
        let home = Sandbox::new();
        let receiving = checkout(&home.path("receiving")).await;
        let elsewhere = checkout(&home.path("elsewhere")).await;
        let finish = crate::transfer::running_between_files(&home.path("receiving/assets"));

        assert!(matches!(
            check_idle(&receiving).await,
            Err(GitError::Failed(message)) if message
                == "A transfer is using this folder. Wait for it to finish or cancel it before trying again."
        ));
        assert!(check_idle(&elsewhere).await.is_ok());

        finish();

        assert!(check_idle(&receiving).await.is_ok());
    }

    #[tokio::test]
    async fn a_folder_the_agent_has_open_is_not_in_use() {
        let home = Sandbox::new();
        std::fs::create_dir_all(home.path("repo/src")).unwrap();
        let _open = std::fs::File::open(home.path("repo/src")).unwrap();

        assert_eq!(in_use(&home.path("repo")).await, Some(false));
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_folder_the_agent_closes_during_the_check_is_not_in_use() {
        let home = Sandbox::new();
        std::fs::create_dir_all(home.path("repo/src")).unwrap();
        let folder = home.path("repo/src");
        let checked = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let walk = std::thread::spawn({
            let checked = checked.clone();
            move || {
                while !checked.load(std::sync::atomic::Ordering::Relaxed) {
                    drop(std::fs::File::open(&folder).unwrap());
                }
            }
        });

        let mut refused = 0;
        for _ in 0..100 {
            if in_use(&home.path("repo")).await != Some(false) {
                refused += 1;
            }
        }
        checked.store(true, std::sync::atomic::Ordering::Relaxed);
        walk.join().unwrap();

        assert_eq!(refused, 0);
    }

    #[tokio::test]
    async fn a_file_the_agent_has_open_is_in_use() {
        let home = Sandbox::new();
        std::fs::create_dir_all(home.path("repo/src")).unwrap();
        std::fs::write(home.path("repo/src/notes"), "open").unwrap();
        let _open = std::fs::File::open(home.path("repo/src/notes")).unwrap();

        assert_eq!(in_use(&home.path("repo")).await, Some(true));
    }

    #[tokio::test]
    async fn a_folder_another_process_has_open_is_in_use() {
        let home = Sandbox::new();
        std::fs::create_dir_all(home.path("repo/src")).unwrap();
        let mut holder = tokio::process::Command::new("/bin/sh")
            .args([
                "-c",
                r#"exec 3<"$1"; echo open; exec sleep 60"#,
                "sh",
                &home.path("repo/src"),
            ])
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut opened = [0; 5];
        holder
            .stdout
            .as_mut()
            .unwrap()
            .read_exact(&mut opened)
            .await
            .unwrap();

        assert_eq!(in_use(&home.path("repo")).await, Some(true));
    }
}
