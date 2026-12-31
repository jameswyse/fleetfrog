use super::*;
use crate::test_support::{Sandbox, git as command, worktree_pair};
use std::os::unix::fs::{PermissionsExt, symlink};

fn sandbox() -> Sandbox {
    let home = Sandbox::new();
    let shared = home.path("FleetFrog Archive");
    let root = match std::env::var_os("FLEETFROG_TEST_ARCHIVE_PARENT") {
        Some(parent) => {
            let path = PathBuf::from(parent).join(random_uuid());
            fs::create_dir(&path).unwrap();
            symlink(&path, &shared).unwrap();
            path
        }
        None => {
            fs::create_dir(&shared).unwrap();
            PathBuf::from(shared)
        }
    };
    fs::write(root.join(".fleetfrog-archive"), random_uuid()).unwrap();
    home
}

async fn fixture(home: &Sandbox) -> String {
    let path = home.path("repo");
    command(&home.path(""), &["init", "-b", "main", &path]).await;
    command(&path, &["config", "user.name", "Test"]).await;
    command(&path, &["config", "user.email", "test@example.org"]).await;
    fs::write(
        home.path("repo/.gitignore"),
        "node_modules/\ndist/\n.env\n*.sqlite\nnotes.md\n.venv/\nbuild/\n",
    )
    .unwrap();
    fs::write(home.path("repo/file"), "committed").unwrap();
    fs::write(home.path("repo/package.json"), "{}").unwrap();
    command(&path, &["add", "."]).await;
    command(&path, &["commit", "-m", "initial"]).await;
    command(&path, &["tag", "v1"]).await;
    command(&path, &["branch", "topic"]).await;
    for message in ["first", "second"] {
        fs::write(home.path("repo/file"), message).unwrap();
        command(&path, &["stash", "push", "-m", message]).await;
    }
    fs::write(home.path("repo/file"), "staged").unwrap();
    command(&path, &["add", "file"]).await;
    fs::write(home.path("repo/file"), "edited").unwrap();
    for name in [".env", "db.sqlite", "notes.md", "a:b\n?", "run"] {
        fs::write(Path::new(&path).join(name), name).unwrap();
    }
    fs::set_permissions(home.path("repo/run"), fs::Permissions::from_mode(0o751)).unwrap();
    symlink("../missing", home.path("repo/link")).unwrap();
    for folder in ["node_modules", "dist", "build", ".venv"] {
        fs::create_dir(Path::new(&path).join(folder)).unwrap();
        fs::write(
            Path::new(&path).join(folder).join(if folder == ".venv" {
                "out.pyc"
            } else {
                "out.js"
            }),
            "cache",
        )
        .unwrap();
    }
    fs::write(home.path("repo/.venv/pyvenv.cfg"), "version").unwrap();
    fs::write(home.path("repo/build/.env"), "secret").unwrap();
    path
}

fn review(home: &Sandbox, path: &str) -> Review {
    let (_, marker) = share(&home.path("")).unwrap();
    files::pack(Path::new(path), &marker, io::sink()).unwrap()
}

fn restore_to(home: &Sandbox, record: &Record) -> io::Result<String> {
    let folders = Folders {
        roots: vec![home.path("")],
        archive_folder: None,
    };
    restore_files(
        &home.path(""),
        &folders,
        &home.path("restored"),
        record,
        free_bytes_at,
    )
}

#[tokio::test]
async fn shared_archive_restore_reports_the_absolute_path_for_discovery() {
    let home = sandbox();
    let path = fixture(&home).await;
    let modified = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    let earlier = std::time::UNIX_EPOCH - std::time::Duration::from_secs(86400);
    fs::write(home.path("repo/earlier"), "fixture").unwrap();
    for (name, time) in [("file", modified), ("earlier", earlier)] {
        File::open(home.path(&format!("repo/{name}")))
            .unwrap()
            .set_modified(time)
            .unwrap();
    }
    let record = save(&home.path(""), &path, &review(&home, &path).fingerprint).unwrap();
    let folders = Folders {
        roots: vec![home.path("")],
        archive_folder: None,
    };
    let outcome = restore(home.path(""), folders, "~/restored".into(), record)
        .await
        .unwrap();
    let ActionOutcome::Succeeded {
        result: ActionResult::Unarchived { path, .. },
    } = outcome
    else {
        panic!("restore failed: {outcome:?}")
    };
    assert!(Path::new(&home.path("restored/.git")).is_dir());
    assert_eq!(path, home.path("restored"));
    for (name, time) in [("file", modified), ("earlier", earlier)] {
        assert_eq!(
            fs::metadata(home.path(&format!("restored/{name}")))
                .unwrap()
                .modified()
                .unwrap(),
            time
        );
    }
}

#[tokio::test]
async fn saving_checks_space_beside_the_original_before_staging() {
    let home = sandbox();
    let path = fixture(&home).await;
    fs::write(home.path("repo/big"), vec![0; 2_000_000]).unwrap();
    let plan = review(&home, &path);
    let result = save_with(
        &home.path(""),
        &path,
        &plan.fingerprint,
        |parent| {
            assert_eq!(parent, Path::new(&path).parent().unwrap());
            Some(5_000_000)
        },
        |_, _| panic!("no copy should start"),
    );
    let error = result.unwrap_err().to_string();
    assert!(
        error.contains("needs 7 MB") && error.contains("5 MB free"),
        "{error}"
    );
    assert_eq!(
        fs::metadata(home.path("repo/big")).unwrap().len(),
        2_000_000
    );
    assert_eq!(
        fs::read_dir(home.path("FleetFrog Archive"))
            .unwrap()
            .count(),
        1
    );
}

#[tokio::test]
async fn restoring_checks_space_on_the_destination_disk_before_copying() {
    let home = sandbox();
    let path = fixture(&home).await;
    fs::write(home.path("repo/big"), vec![0; 2_000_000]).unwrap();
    let record = save(&home.path(""), &path, &review(&home, &path).fingerprint).unwrap();
    let destination = home.path("destination");
    fs::create_dir(&destination).unwrap();
    let folders = Folders {
        roots: vec![destination.clone()],
        archive_folder: None,
    };
    let target = home.path("destination/restored");
    let error = restore_files(&home.path(""), &folders, &target, &record, |parent| {
        assert_eq!(parent, fs::canonicalize(&destination).unwrap());
        Some(3_000_000)
    })
    .unwrap_err()
    .to_string();
    assert!(
        error.contains("needs 5 MB") && error.contains("3 MB free"),
        "{error}"
    );
    assert_eq!(fs::read_dir(destination).unwrap().count(), 0);
    restore_to(&home, &record).unwrap();
}

#[tokio::test]
async fn round_trip_preserves_local_work_and_verifies_each_file() {
    let home = sandbox();
    let path = fixture(&home).await;
    let old = command(&path, &["rev-parse", "stash@{1}"]).await;
    let plan = review(&home, &path);
    assert_eq!(plan.excluded, [".venv", "dist", "node_modules"]);
    assert_eq!(plan.before_bytes - plan.kept_bytes, 22);
    assert!(plan.kept.contains(&".env".to_owned()));
    let record = save(&home.path(""), &path, &plan.fingerprint).unwrap();
    let (root, _) = share(&home.path("")).unwrap();
    let dir = root.join(&record.id);
    let bundle = dir.join("history.bundle");
    let refs = command(&path, &["bundle", "list-heads", bundle.to_str().unwrap()]).await;
    for name in [
        &old,
        "refs/heads/topic",
        "refs/tags/v1",
        "refs/fleetfrog/archive/stashes/1",
    ] {
        assert!(refs.contains(name), "{refs}");
    }
    restore_to(&home, &record).unwrap();
    let restored = home.path("restored");
    assert_eq!(command(&restored, &["show", ":file"]).await, "staged");
    assert_eq!(command(&restored, &["rev-parse", "stash@{1}"]).await, old);
    assert_eq!(
        command(&restored, &["branch", "--show-current"]).await,
        "main"
    );
    for file in [
        "file",
        ".env",
        "db.sqlite",
        "notes.md",
        "a:b\n?",
        "run",
        "build/.env",
    ] {
        assert_eq!(
            fs::read(Path::new(&restored).join(file)).unwrap(),
            fs::read(Path::new(&path).join(file)).unwrap()
        );
    }
    assert_eq!(
        fs::read_link(home.path("restored/link")).unwrap(),
        Path::new("../missing")
    );
    assert_eq!(
        fs::metadata(home.path("restored/run"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o751
    );
    assert!(!Path::new(&restored).join("node_modules").exists());
    assert!(restore_to(&home, &record).is_err());
    fs::rename(&restored, home.path("safe")).unwrap();
    for file in ["history.bundle", "files.tar", "archive.json"] {
        let original = fs::read(dir.join(file)).unwrap();
        fs::write(dir.join(file), "truncated").unwrap();
        assert!(restore_to(&home, &record).is_err());
        assert!(!Path::new(&restored).exists());
        fs::write(dir.join(file), original).unwrap();
    }
    assert!(Path::new(&path).join(".env").exists());
}

#[tokio::test]
async fn changed_or_offline_never_removes_source() {
    let home = sandbox();
    let path = fixture(&home).await;
    let fingerprint = review(&home, &path).fingerprint;
    fs::write(home.path("repo/file"), "another change").unwrap();
    assert!(save(&home.path(""), &path, &fingerprint).is_err());
    fs::rename(home.path("FleetFrog Archive"), home.path("away")).unwrap();
    fs::create_dir(home.path("FleetFrog Archive")).unwrap();
    assert!(
        save(&home.path(""), &path, &fingerprint)
            .unwrap_err()
            .to_string()
            .contains("offline")
    );
    assert_eq!(
        fs::read_to_string(home.path("repo/file")).unwrap(),
        "another change"
    );
    assert_eq!(
        fs::read_dir(home.path("FleetFrog Archive"))
            .unwrap()
            .count(),
        0
    );
}

#[tokio::test]
async fn archives_to_distinct_folders_and_keeps_the_original_in_trash() {
    let home = sandbox();
    let path = fixture(&home).await;
    let fingerprint = review(&home, &path).fingerprint;
    let first = save(&home.path(""), &path, &fingerprint).unwrap();
    let second = save(&home.path(""), &path, &fingerprint).unwrap();
    assert_ne!(first.id, second.id);
    let location = git::locate_checkout(&path).await.unwrap();
    let trash = home.path("Trash");
    let outcome = archive(
        &location,
        home.path(""),
        fingerprint,
        trash.clone(),
        async |_| true,
    )
    .await
    .unwrap();
    assert!(
        matches!(outcome, ActionOutcome::Succeeded { .. }),
        "{outcome:?}"
    );
    assert!(!Path::new(&path).exists());
    let item = store::list_trash(&trash).unwrap().pop().unwrap();
    assert!(
        Path::new(&store::item_checkout_path(&trash, &item.id))
            .join("node_modules/out.js")
            .exists()
    );
    restore_to(&home, &first).unwrap();
}

#[tokio::test]
async fn refuses_linked_worktrees_and_external_git_data() {
    let home = sandbox();
    let (main, linked) = worktree_pair(&home).await;
    for location in [main, linked] {
        assert!(files::pack(Path::new(&location.path), "share", io::sink()).is_err());
    }
    let path = fixture(&home).await;
    fs::create_dir(home.path("repo/.git/modules")).unwrap();
    assert!(
        files::pack(Path::new(&path), "share", io::sink())
            .unwrap_err()
            .to_string()
            .contains("submodules")
    );
}

#[tokio::test]
async fn protects_tracked_output_local_data_and_unreferenced_commits() {
    let home = sandbox();
    let path = fixture(&home).await;
    fs::write(home.path("repo/dist/handmade"), "original").unwrap();
    command(&path, &["add", "-f", "dist/handmade"]).await;
    command(&path, &["commit", "-m", "temporary"]).await;
    let commit = command(&path, &["rev-parse", "HEAD"]).await;
    command(&path, &["reset", "--soft", "HEAD~"]).await;
    fs::write(home.path("repo/node_modules/store.sqlite3"), "local").unwrap();
    let review = review(&home, &path);
    assert_eq!(review.excluded, [".venv"]);
    let saved = save(&home.path(""), &path, &review.fingerprint).unwrap();
    let bundle = share(&home.path(""))
        .unwrap()
        .0
        .join(&saved.id)
        .join("history.bundle");
    assert!(
        command(&path, &["bundle", "list-heads", bundle.to_str().unwrap()])
            .await
            .contains(&commit)
    );
    restore_to(&home, &saved).unwrap();
    assert_eq!(
        fs::read_to_string(home.path("restored/dist/handmade")).unwrap(),
        "original"
    );
    assert_eq!(
        fs::read_to_string(home.path("restored/node_modules/store.sqlite3")).unwrap(),
        "local"
    );
}

#[tokio::test]
async fn catalogue_failure_share_loss_or_a_late_edit_keeps_the_original() {
    for failure in ["disconnect", "offline", "withdrawn", "edit", "trash"] {
        let home = sandbox();
        let path = fixture(&home).await;
        let location = git::locate_checkout(&path).await.unwrap();
        let trash = home.path("Trash");
        let outcome = archive(
            &location,
            home.path(""),
            review(&home, &path).fingerprint,
            trash.clone(),
            async |record| {
                match failure {
                    "withdrawn" => {
                        let folder = PathBuf::from(home.path("FleetFrog Archive")).join(record.id);
                        fs::rename(
                            folder.join("archive.json"),
                            folder.join(".fleetfrog-deleting"),
                        )
                        .unwrap();
                    }
                    "disconnect" => return false,
                    "offline" => {
                        fs::rename(home.path("FleetFrog Archive"), home.path("away")).unwrap()
                    }
                    "edit" => fs::write(home.path("repo/file"), "late edit").unwrap(),
                    _ => fs::write(&trash, "occupied").unwrap(),
                }
                true
            },
        )
        .await
        .unwrap();
        assert!(
            matches!(outcome, ActionOutcome::Failed { .. }),
            "{failure}: {outcome:?}"
        );
        assert_eq!(
            fs::read_to_string(home.path("repo/file")).unwrap(),
            if failure == "edit" {
                "late edit"
            } else {
                "edited"
            }
        );
        assert_eq!(fs::read_to_string(home.path("repo/.env")).unwrap(), ".env");
    }
}

fn copy_busy(outcome: &ActionOutcome) -> bool {
    matches!(outcome, ActionOutcome::Failed { message } if message.contains("Another machine is using this copy"))
}

async fn retry_when_busy(remove: impl AsyncFn() -> ActionOutcome) -> ActionOutcome {
    use std::time::{Duration, Instant};

    let deadline = Instant::now() + Duration::from_secs(1);
    let mut outcome = remove().await;
    while copy_busy(&outcome) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
        outcome = remove().await;
    }
    outcome
}

#[tokio::test]
async fn purge_blocks_deletion_while_packing() {
    purge_overlap(true).await;
}

#[tokio::test]
async fn purge_blocks_deletion_before_removing_the_original() {
    purge_overlap(false).await;
}

async fn purge_overlap(during_pack: bool) {
    use std::os::unix::net::UnixStream;

    let home = sandbox();
    let path = fixture(&home).await;
    fs::write(home.path("repo/large"), vec![1; 2 * 1024 * 1024]).unwrap();
    let record = save(&home.path(""), &path, &review(&home, &path).fingerprint).unwrap();
    let other = Sandbox::new();
    symlink(
        home.path("FleetFrog Archive"),
        other.path("FleetFrog Archive"),
    )
    .unwrap();
    let remove = || delete(other.path(""), record.clone(), async || true);
    let blocked = async || {
        let outcome = remove().await;
        assert!(copy_busy(&outcome), "{outcome:?}");
    };
    if during_pack {
        let (mut reader, writer) = UnixStream::pair().unwrap();
        let check = tokio::spawn(check_with_output(
            home.path(""),
            record.clone(),
            Some(path.clone()),
            writer,
        ));
        let mut reader = tokio::task::spawn_blocking(move || {
            reader.read_exact(&mut [0]).unwrap();
            reader
        })
        .await
        .unwrap();
        assert!(!check.is_finished());
        blocked().await;
        let directory = share(&home.path("")).unwrap().0.join(&record.id);
        let manifest = directory.join("archive.json");
        let withdrawn = directory.join("withdrawn");
        fs::rename(&manifest, &withdrawn).unwrap();
        tokio::task::spawn_blocking(move || io::copy(&mut reader, &mut io::sink()))
            .await
            .unwrap()
            .unwrap();
        assert!(check.await.unwrap().is_err());
        fs::rename(withdrawn, manifest).unwrap();
    } else {
        let guard = check_before_purge(home.path(""), record.clone(), Some(path.clone()))
            .await
            .unwrap();
        blocked().await;
        drop(guard);
    }
    let retry = retry_when_busy(remove).await;
    assert!(
        matches!(retry, ActionOutcome::Succeeded { .. }),
        "{retry:?}"
    );
    assert!(Path::new(&path).join("large").exists());
}

#[tokio::test]
async fn a_purge_requires_an_intact_share_and_an_unchanged_original() {
    let home = sandbox();
    let path = fixture(&home).await;
    let location = git::locate_checkout(&path).await.unwrap();
    let trash = home.path("Trash");
    let outcome = archive(
        &location,
        home.path(""),
        review(&home, &path).fingerprint,
        trash.clone(),
        async |_| true,
    )
    .await
    .unwrap();
    assert!(
        matches!(outcome, ActionOutcome::Succeeded { .. }),
        "{outcome:?}"
    );
    let item = store::list_trash(&trash).unwrap().pop().unwrap();
    let record = store::archived_copy(&trash, &item.id).unwrap().unwrap();
    let original = store::item_checkout_path(&trash, &item.id);
    let check = || check_before_purge(home.path(""), record.clone(), Some(original.clone()));
    check().await.unwrap();
    let (root, _) = share(&home.path("")).unwrap();
    fs::rename(home.path("FleetFrog Archive"), home.path("offline")).unwrap();
    assert!(check().await.is_err());
    let context = crate::test_support::context();
    let blocked = super::super::trash::purge_checkout(&home.path(""), &trash, &item.id, &context)
        .await
        .unwrap();
    assert!(matches!(blocked, ActionOutcome::Failed { .. }));
    fs::rename(home.path("offline"), home.path("FleetFrog Archive")).unwrap();
    check().await.unwrap();
    let file = root.join(&record.id).join("files.tar");
    let bytes = fs::read(&file).unwrap();
    fs::write(&file, "short").unwrap();
    assert!(check().await.is_err());
    fs::write(&file, bytes).unwrap();
    let marker = PathBuf::from(store::item_directory(&trash, &item.id)).join("verifying");
    File::create_new(&marker).unwrap();
    let root_home = home.path("");
    let purge = || super::super::trash::purge_checkout(&root_home, &trash, &item.id, &context);
    assert!(matches!(
        purge().await.unwrap(),
        ActionOutcome::Failed { .. }
    ));
    fs::remove_file(&marker).unwrap();
    fs::write(Path::new(&original).join("file"), "late edit").unwrap();
    assert!(check().await.is_err());
    assert!(Path::new(&original).join(".env").exists());
}

#[tokio::test]
async fn a_different_disk_holds_its_own_trash_and_can_be_disconnected() {
    let home = sandbox();
    let path = fixture(&home).await;
    let location = git::locate_checkout(&path).await.unwrap();
    let index = home.path("FleetFrog Archive/index");
    let outcome = archive(
        &location,
        home.path(""),
        review(&home, &path).fingerprint,
        index.clone(),
        async |_| true,
    )
    .await
    .unwrap();
    assert!(
        matches!(outcome, ActionOutcome::Succeeded { .. }),
        "{outcome:?}"
    );
    let item = store::list_trash(&index).unwrap().pop().unwrap();
    let disk = store::trash_disk(&index, &item.id).unwrap();
    let original = store::item_checkout_path(&disk, &item.id);
    assert!(Path::new(&original).join(".env").exists());
    if std::env::var_os("FLEETFROG_TEST_ARCHIVE_PARENT").is_some() {
        assert_ne!(index, disk);
        fs::rename(&disk, home.path("offline")).unwrap();
        assert!(store::trash_disk(&index, &item.id).is_err());
        assert_eq!(store::list_trash(&index).unwrap().len(), 1);
        fs::rename(home.path("offline"), &disk).unwrap();
    }
    let restored =
        super::super::trash::restore_checkout(&index, &item.id, &crate::test_support::context())
            .await
            .unwrap();
    assert!(
        matches!(restored, ActionOutcome::Succeeded { .. }),
        "{restored:?}"
    );
    assert!(store::list_trash(&index).unwrap().is_empty());
    assert!(Path::new(&path).join(".env").exists());
}

#[tokio::test]
#[ignore]
async fn multi_gigabyte_history_on_a_mounted_share() {
    let home = sandbox();
    let path = fixture(&home).await;
    let mut random = File::open("/dev/urandom").unwrap();
    for index in 0..4 {
        let mut blob = File::create(home.path("repo/large")).unwrap();
        io::copy(&mut (&mut random).take(550 * 1024 * 1024), &mut blob).unwrap();
        command(&path, &["-c", "core.compression=0", "add", "large"]).await;
        command(&path, &["commit", "-m", &format!("large {index}")]).await;
    }
    command(&path, &["rm", "large"]).await;
    command(&path, &["commit", "-m", "removed"]).await;
    let review = review(&home, &path);
    assert!(review.kept_bytes > 2_147_483_648);
    let start = std::time::Instant::now();
    let saved = save(&home.path(""), &path, &review.fingerprint).unwrap();
    eprintln!(
        "saved and checked {} bytes in {:?}",
        saved.stored_bytes,
        start.elapsed()
    );
    restore_to(&home, &saved).unwrap();
    assert_eq!(
        command(&home.path("restored"), &["rev-parse", "HEAD"]).await,
        command(&path, &["rev-parse", "HEAD"]).await
    );
}

#[tokio::test]
async fn failed_writes_readback_and_publication_leave_no_finished_archive() {
    let home = sandbox();
    let path = fixture(&home).await;
    let plan = review(&home, &path);
    for failure in [
        "files.tar",
        "history.bundle",
        "corrupt",
        "changed",
        "marker",
        "manifest",
    ] {
        let (root, marker) = share(&home.path("")).unwrap();
        let mut share_dir = None;
        let result = save_with(
            &home.path(""),
            &path,
            &plan.fingerprint,
            free_bytes_at,
            |from, to| {
                let dir = to.parent().unwrap();
                share_dir = Some(dir.to_path_buf());
                if to.file_name().unwrap() == failure {
                    fs::write(to, "partial")?;
                    return Err(io::Error::from_raw_os_error(libc::ENOSPC));
                }
                let hash = files::copy(from, to)?;
                if to.ends_with("history.bundle") {
                    match failure {
                        "corrupt" => fs::write(dir.join("files.tar"), "truncated")?,
                        "changed" => fs::write(home.path("repo/new"), "new work")?,
                        "marker" => fs::write(root.join(".fleetfrog-archive"), random_uuid())?,
                        "manifest" => fs::create_dir(dir.join("archive.json"))?,
                        _ => {}
                    }
                }
                Ok(hash)
            },
        );
        assert!(result.is_err(), "{failure}");
        assert!(!share_dir.unwrap().join("archive.json").is_file());
        assert_eq!(
            fs::read_to_string(home.path("repo/file")).unwrap(),
            "edited"
        );
        if failure == "changed" {
            fs::remove_file(home.path("repo/new")).unwrap();
        }
        if failure == "marker" {
            fs::write(root.join(".fleetfrog-archive"), marker).unwrap();
        }
    }
}

#[tokio::test]
async fn simultaneous_archives_keep_both_copies() {
    let home = sandbox();
    let path = fixture(&home).await;
    let plan = review(&home, &path);
    let run = || save(&home.path(""), &path, &plan.fingerprint).unwrap();
    std::thread::scope(|scope| {
        let first = scope.spawn(run);
        let second = run();
        let first = first.join().unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(first.files_hash, second.files_hash);
    });
}

#[tokio::test]
async fn refuses_case_collisions_without_overwriting_an_existing_file() {
    let home = sandbox();
    let path = fixture(&home).await;
    fs::write(home.path("repo/Case"), "one").unwrap();
    if Path::new(&home.path("repo/case")).exists() {
        let tar = home.path("case.tar");
        let mut builder = tar::Builder::new(File::create(&tar).unwrap());
        for name in ["Case", "case"] {
            let mut header = tar::Header::new_gnu();
            header.set_size(3);
            header.set_mode(0o600);
            builder
                .append_data(&mut header, name, "one".as_bytes())
                .unwrap();
        }
        builder.finish().unwrap();
        let stage = Stage::new(Path::new(&home.path(""))).unwrap();
        assert!(files::unpack(Path::new(&tar), &stage.0).is_err());
        assert_eq!(fs::read_to_string(stage.0.join("Case")).unwrap(), "one");
    } else {
        fs::write(home.path("repo/case"), "two").unwrap();
        let saved = save(&home.path(""), &path, &review(&home, &path).fingerprint).unwrap();
        restore_to(&home, &saved).unwrap();
        assert_eq!(
            fs::read_to_string(home.path("restored/Case")).unwrap(),
            "one"
        );
        assert_eq!(
            fs::read_to_string(home.path("restored/case")).unwrap(),
            "two"
        );
    }
}

#[tokio::test]
async fn killing_the_writer_before_publication_leaves_the_checkout_in_place() {
    use std::os::unix::process::ExitStatusExt;
    const CHILD: &str = "FLEETFROG_TEST_INTERRUPTED_WRITER";
    if let Ok(home) = std::env::var(CHILD) {
        let repo = Path::new(&home).join("repo");
        let fingerprint = files::pack(&repo, &share(&home).unwrap().1, io::sink())
            .unwrap()
            .fingerprint;
        let _ = save_with(
            &home,
            repo.to_str().unwrap(),
            &fingerprint,
            free_bytes_at,
            |from, to| {
                let hash = files::copy(from, to)?;
                if to.ends_with("files.tar") {
                    std::process::Command::new("kill")
                        .args(["-KILL", &std::process::id().to_string()])
                        .status()?;
                }
                Ok(hash)
            },
        );
        panic!("the writer wasn't interrupted");
    }
    let home = sandbox();
    let path = fixture(&home).await;
    let status=std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact","actions::shared::tests::killing_the_writer_before_publication_leaves_the_checkout_in_place"])
        .env(CHILD,home.path("")).status().unwrap();
    assert_eq!(status.signal(), Some(libc::SIGKILL));
    let (root, _) = share(&home.path("")).unwrap();
    let unfinished = fs::read_dir(&root)
        .unwrap()
        .flatten()
        .find(|e| e.path().is_dir())
        .unwrap()
        .path();
    assert!(unfinished.join("files.tar").exists());
    assert!(!unfinished.join("archive.json").exists());
    assert_eq!(
        fs::read_to_string(Path::new(&path).join("file")).unwrap(),
        "edited"
    );
}

#[tokio::test]
async fn unfamiliar_data_inside_ignored_output_is_kept_and_generated_changes_invalidate_review() {
    let home = sandbox();
    let path = fixture(&home).await;
    let plan = review(&home, &path);
    fs::write(home.path("repo/dist/out.js"), "other").unwrap();
    assert_ne!(review(&home, &path).fingerprint, plan.fingerprint);
    fs::write(home.path("repo/dist/data.duckdb"), "only copy").unwrap();
    fs::write(home.path("repo/node_modules/journal"), "unknown").unwrap();
    let current = review(&home, &path);
    assert_eq!(current.excluded, [".venv"]);
    assert!(current.kept.contains(&"dist/data.duckdb".to_owned()));
    assert!(save(&home.path(""), &path, &plan.fingerprint).is_err());
    let record = save(&home.path(""), &path, &current.fingerprint).unwrap();
    restore_to(&home, &record).unwrap();
    assert_eq!(
        fs::read_to_string(home.path("restored/dist/data.duckdb")).unwrap(),
        "only copy"
    );
}

#[tokio::test]
async fn recognizes_package_managers_virtual_environments_and_cargo_but_keeps_local_data() {
    let home = sandbox();
    let path = fixture(&home).await;
    fs::write(
        home.path("repo/.gitignore"),
        "node_modules/\n.venv/\ntarget/\n",
    )
    .unwrap();
    let root = Path::new(&path);
    for file in [
        "node_modules/.modules.yaml",
        "node_modules/.pnpm-workspace-state-v1.json",
        "node_modules/.pnpm/example@1/node_modules/example/tsconfig.json",
        "web/node_modules/.package-lock.json",
        "web/node_modules/esbuild/bin/esbuild",
        "web/node_modules/example/NOTICE",
        ".venv/bin/pip3.14",
        ".venv/lib/python3.14/site-packages/pip/licenses/LICENSE.txt",
        "target/.rustc_info.json",
        "target/debug/build/dependency/invoked.timestamp",
        "target/debug/build/dependency/stderr",
        "target/debug/hello",
    ] {
        let dest = root.join(file);
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::write(&dest, "regenerated").unwrap();
    }
    symlink(
        ".pnpm/example@1/node_modules/example",
        root.join("node_modules/example"),
    )
    .unwrap();
    symlink("lib", root.join(".venv/lib64")).unwrap();
    symlink("/usr/bin/python3", root.join(".venv/bin/python3.14")).unwrap();
    assert_eq!(
        review(&home, &path).excluded,
        [".venv", "node_modules", "target", "web/node_modules"]
    );
    fs::write(root.join("target/debug/local.duckdb"), "only copy").unwrap();
    fs::write(root.join("node_modules/.env.local"), "only copy").unwrap();
    fs::write(root.join(".venv/lib/notes.md"), "only copy").unwrap();
    assert_eq!(review(&home, &path).excluded, ["web/node_modules"]);
}

#[tokio::test]
async fn deletion_checks_identity_and_links_and_keeps_unrelated_files() {
    let home = sandbox();
    let path = fixture(&home).await;
    let original = save(&home.path(""), &path, &review(&home, &path).fingerprint).unwrap();
    let other = Sandbox::new();
    let share = PathBuf::from(home.path("FleetFrog Archive"));
    symlink(&share, other.path("FleetFrog Archive")).unwrap();
    let dir = share.join(&original.id);
    let remove = |record| delete(other.path(""), record, async || true);
    let mut changed = original.clone();
    changed.original_path.push_str("-different");
    assert!(matches!(
        remove(changed).await,
        ActionOutcome::Failed { .. }
    ));
    let marker = share.join(".fleetfrog-archive");
    fs::write(&marker, random_uuid()).unwrap();
    assert!(matches!(
        remove(original.clone()).await,
        ActionOutcome::Failed { .. }
    ));
    fs::write(&marker, &original.share).unwrap();
    for name in ["archive.json", "files.tar", "history.bundle", ""] {
        let target = if name.is_empty() {
            dir.clone()
        } else {
            dir.join(name)
        };
        let elsewhere = share.join("elsewhere");
        fs::rename(&target, &elsewhere).unwrap();
        symlink(&elsewhere, &target).unwrap();
        assert!(matches!(
            remove(original.clone()).await,
            ActionOutcome::Failed { .. }
        ));
        fs::remove_file(&target).unwrap();
        fs::rename(&elsewhere, &target).unwrap();
    }
    let held = hold_copy(&home.path(""), &original).unwrap();
    assert!(matches!(
        remove(original.clone()).await,
        ActionOutcome::Failed { .. }
    ));
    drop(held);
    assert!(matches!(
        retry_when_busy(async || delete(other.path(""), original.clone(), async || false).await).await,
        ActionOutcome::Failed {message} if message.contains("confirm the deletion")
    ));
    let swapped = retry_when_busy(async || {
        delete(other.path(""), original.clone(), async || {
            fs::write(&marker, random_uuid()).unwrap();
            true
        })
        .await
    })
    .await;
    assert!(
        matches!(swapped, ActionOutcome::Failed { message } if message.contains("finish deleting"))
    );
    fs::write(&marker, &original.share).unwrap();
    assert!(dir.join("archive.json").exists());
    fs::write(dir.join("notes"), "mine").unwrap();
    fs::write(dir.join("files.tar"), "damaged").unwrap();
    assert!(matches!(
        retry_when_busy(async || remove(original.clone()).await).await,
        ActionOutcome::Succeeded { .. }
    ));
    assert_eq!(fs::read_to_string(dir.join("notes")).unwrap(), "mine");
    assert!(
        check_before_purge(home.path(""), original.clone(), None)
            .await
            .unwrap_err()
            .contains("restore it from Trash")
    );
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    assert!(matches!(
        remove(original).await,
        ActionOutcome::Succeeded { .. }
    ));
}

#[tokio::test]
async fn interrupted_deletion_is_not_restorable_and_can_finish_on_another_machine() {
    let home = sandbox();
    let path = fixture(&home).await;
    let record = save(&home.path(""), &path, &review(&home, &path).fingerprint).unwrap();
    let other = Sandbox::new();
    let root = PathBuf::from(home.path("FleetFrog Archive"));
    symlink(&root, other.path("FleetFrog Archive")).unwrap();
    let dir = root.join(&record.id);
    fs::rename(
        dir.join("archive.json"),
        dir.join(format!(".fleetfrog-deleting-{}", random_uuid())),
    )
    .unwrap();
    fs::remove_file(dir.join("files.tar")).unwrap();
    assert!(restore_to(&other, &record).is_err());
    assert!(!Path::new(&other.path("restored")).exists());
    for _ in 0..2 {
        let result = delete(other.path(""), record.clone(), async || true).await;
        assert!(
            matches!(result, ActionOutcome::Succeeded { .. }),
            "{result:?}"
        );
        assert!(!dir.exists());
    }
}
