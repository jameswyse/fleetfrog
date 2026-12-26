use std::fs::{self, Metadata};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{Error, ErrorKind, Result};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::silent_drives::{PLACES_ASKED_AT_ONCE, Steps, ask};
use futures_util::{StreamExt, stream};

const TIMESTAMP_GRANULARITY: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, Debug)]
pub struct Fingerprint {
    digest: u64,
    settled: bool,
}

impl Fingerprint {
    pub fn proves_unchanged(&self, now: &Fingerprint) -> bool {
        self.settled && self.digest == now.digest
    }
}

pub struct SharedFiles {
    hasher: DefaultHasher,
    newest_seconds: u64,
    taken_at: SystemTime,
    links: Vec<PathBuf>,
}

impl SharedFiles {
    pub async fn finish(self) -> Option<Fingerprint> {
        let steps = Steps::default();
        let mut reading = Reading {
            hasher: self.hasher,
            newest_seconds: self.newest_seconds,
            steps: &steps,
        };
        let mut files = stream::iter(self.links)
            .map(|link| async move {
                let name = link.clone();
                let result = ask(&link.to_string_lossy(), move || fs::symlink_metadata(name)).await;
                (link, result)
            })
            .buffered(PLACES_ASKED_AT_ONCE);
        while let Some((link, metadata)) = files.next().await {
            reading.add(&link, metadata.ok()?).ok()?;
        }
        let newest = UNIX_EPOCH + Duration::from_secs(reading.newest_seconds);
        Some(Fingerprint {
            digest: reading.hasher.finish(),
            settled: newest + TIMESTAMP_GRANULARITY < self.taken_at,
        })
    }
}

pub fn fingerprint_repository(common_directory: &str, steps: &Steps) -> Result<SharedFiles> {
    let taken_at = SystemTime::now();
    let common = Path::new(common_directory);
    let mut reading = Reading {
        hasher: DefaultHasher::new(),
        newest_seconds: 0,
        steps,
    };

    for name in [
        "config",
        "config.worktree",
        "packed-refs",
        "logs/refs/stash",
        "shallow",
        "reftable/tables.list",
    ] {
        reading.add_file(&common.join(name))?;
    }

    reading.add_tree(&common.join("refs"))?;
    let mut links = Vec::new();
    reading.add_worktrees(&common.join("worktrees"), &mut links)?;
    Ok(SharedFiles {
        hasher: reading.hasher,
        newest_seconds: reading.newest_seconds,
        taken_at,
        links,
    })
}

struct Reading<'a> {
    hasher: DefaultHasher,
    newest_seconds: u64,
    steps: &'a Steps,
}

impl Reading<'_> {
    fn add(&mut self, path: &Path, metadata: Result<Metadata>) -> Result<()> {
        self.steps.advance();
        path.hash(&mut self.hasher);

        match metadata {
            Ok(found) => {
                (
                    found.dev(),
                    found.ino(),
                    found.size(),
                    found.mtime(),
                    found.mtime_nsec(),
                    found.ctime(),
                    found.ctime_nsec(),
                )
                    .hash(&mut self.hasher);

                let newest = u64::try_from(found.mtime().max(found.ctime())).unwrap_or(0);

                self.newest_seconds = self.newest_seconds.max(newest);
                Ok(())
            }
            Err(error)
                if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
            {
                false.hash(&mut self.hasher);
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    fn add_file(&mut self, path: &Path) -> Result<()> {
        self.add(path, fs::metadata(path))
    }

    fn add_tree(&mut self, path: &Path) -> Result<()> {
        let metadata = fs::symlink_metadata(path)?;

        if metadata.is_symlink() {
            return Err(Error::from(ErrorKind::Unsupported));
        }

        let is_directory = metadata.is_dir();

        self.add(path, Ok(metadata))?;

        if is_directory {
            for child in children(path)? {
                self.add_tree(&child)?;
            }
        }

        Ok(())
    }

    fn add_worktrees(&mut self, path: &Path, links: &mut Vec<PathBuf>) -> Result<()> {
        self.add_file(path)?;

        let linked = match children(path) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
            linked => linked?,
        };

        for directory in linked {
            for name in [
                "HEAD",
                "gitdir",
                "locked",
                "config.worktree",
                "reftable/tables.list",
            ] {
                self.add_file(&directory.join(name))?;
            }

            match super::linked_git_file(&directory) {
                Ok(link) => links.push(link),
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }

        Ok(())
    }
}

fn children(path: &Path) -> Result<Vec<PathBuf>> {
    let mut children = fs::read_dir(path)?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<Result<Vec<_>>>()?;

    children.sort_unstable();
    Ok(children)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{Sandbox, git};

    async fn check_every_change_shows(format: &str) {
        let home = Sandbox::new();
        let main = home.path("main");
        let linked = home.path("linked");
        let format = format!("init.defaultRefFormat={format}");

        git(
            &home.path(""),
            &["-c", &format, "init", "-q", "-b", "main", &main],
        )
        .await;
        git(&main, &["config", "user.name", "Fixture"]).await;
        git(&main, &["config", "user.email", "fixture@example.com"]).await;

        let common = home.path("main/.git");
        let read = async || {
            fingerprint_repository(&common, &Steps::default())
                .unwrap()
                .finish()
                .await
                .unwrap()
                .digest
        };
        let mut before = read().await;
        let changes: [(&str, &[&str]); 20] = [
            (&main, &["commit", "--allow-empty", "-m", "one"]),
            (&main, &["commit", "--allow-empty", "-m", "two"]),
            (&main, &["branch", "group/topic", "HEAD~1"]),
            (&main, &["branch", "-f", "group/topic", "HEAD"]),
            (&main, &["branch", "-m", "group/topic", "topic"]),
            (&main, &["update-ref", "refs/remotes/origin/main", "HEAD~1"]),
            (&main, &["update-ref", "refs/remotes/origin/next", "HEAD"]),
            (
                &main,
                &[
                    "symbolic-ref",
                    "refs/remotes/origin/HEAD",
                    "refs/remotes/origin/main",
                ],
            ),
            (&main, &["config", "branch.main.remote", "origin"]),
            (&main, &["config", "branch.main.merge", "refs/heads/main"]),
            (&main, &["config", "extensions.worktreeConfig", "true"]),
            (
                &main,
                &[
                    "config",
                    "--worktree",
                    "branch.main.merge",
                    "refs/heads/next",
                ],
            ),
            (&main, &["pack-refs", "--all"]),
            (&main, &["update-ref", "-d", "refs/remotes/origin/next"]),
            (&main, &["worktree", "add", &linked, "topic"]),
            (&linked, &["switch", "-c", "other"]),
            (&linked, &["switch", "--detach"]),
            (&main, &["worktree", "lock", &linked]),
            (&main, &["worktree", "unlock", &linked]),
            (&main, &["branch", "-D", "other"]),
        ];

        for (folder, arguments) in changes {
            git(folder, arguments).await;

            let after = read().await;

            assert_ne!(before, after, "git {} went unnoticed", arguments.join(" "));
            before = after;
        }

        assert_eq!(before, read().await);
        fs::rename(&linked, home.path("moved")).unwrap();
        assert_ne!(before, read().await);

        let missing = read().await;

        git(&main, &["worktree", "prune"]).await;
        assert_ne!(missing, read().await);

        for name in ["older", "newer"] {
            fs::write(home.path("main/notes"), name).unwrap();
            git(&main, &["stash", "push", "-u", "-m", name]).await;
        }

        let both = read().await;

        git(&main, &["reflog", "delete", "--rewrite", "refs/stash@{1}"]).await;
        assert_ne!(both, read().await);
    }

    #[tokio::test]
    async fn every_change_to_refs_or_worktrees_shows_in_ref_files() {
        check_every_change_shows("files").await;
    }

    #[tokio::test]
    async fn every_change_to_refs_or_worktrees_shows_in_a_reftable() {
        check_every_change_shows("reftable").await;
    }

    #[tokio::test]
    async fn a_repository_that_changed_moments_ago_proves_nothing() {
        let home = Sandbox::new();
        let main = home.path("main");

        git(&home.path(""), &["init", "-q", "-b", "main", &main]).await;

        let common = home.path("main/.git");
        let read = async || {
            fingerprint_repository(&common, &Steps::default())
                .unwrap()
                .finish()
                .await
                .unwrap()
        };
        let fresh = read().await;

        assert!(!fresh.proves_unchanged(&read().await));
        tokio::time::sleep(TIMESTAMP_GRANULARITY + Duration::from_millis(1_100)).await;
        assert!(!fresh.proves_unchanged(&read().await));
        assert!(read().await.proves_unchanged(&read().await));
    }

    #[tokio::test]
    async fn refs_reached_through_a_link_are_never_reused() {
        let home = Sandbox::new();
        let main = home.path("main");

        git(&home.path(""), &["init", "-q", "-b", "main", &main]).await;
        fs::rename(home.path("main/.git/refs"), home.path("refs")).unwrap();
        std::os::unix::fs::symlink(home.path("refs"), home.path("main/.git/refs")).unwrap();

        assert!(fingerprint_repository(&home.path("main/.git"), &Steps::default()).is_err());
    }
}
