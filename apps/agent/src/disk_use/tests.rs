use std::fs::{self, File};
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::Path;
use std::time::{Duration, SystemTime};

use super::*;
use crate::git::locate_checkout;
use crate::test_support::{Sandbox, git};

const LARGE: usize = 1024 * 1024;
const LARGE_BYTES: u64 = LARGE as u64;
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

fn write(path: &str, length: usize) {
    fs::create_dir_all(Path::new(path).parent().unwrap()).unwrap();
    fs::write(path, vec![7; length]).unwrap();
}

async fn repository(path: &str, ignored: &str) -> CheckoutLocation {
    fs::create_dir_all(path).unwrap();
    fs::write(format!("{path}/.gitignore"), ignored).unwrap();
    git(path, &["init", "-q", "-b", "main"]).await;
    git(path, &["config", "user.name", "Fixture"]).await;
    git(path, &["config", "user.email", "fixture@example.com"]).await;
    git(path, &["add", "."]).await;
    git(path, &["commit", "-q", "-m", "Plant plums"]).await;
    locate_checkout(path).await.unwrap()
}

fn folders(home: &Sandbox, checkouts: Vec<CheckoutLocation>) -> MeasuredFolders {
    MeasuredFolders {
        checkouts,
        archive: None,
        trash: home.path("trash"),
        home: home.path(""),
        sessions: Vec::new(),
    }
}

fn measure_now(folders: MeasuredFolders) -> Measured {
    let disk = HomeDisk::read(&folders.home);
    let (starts, claimed) = Starts::claim(folders, &disk);

    measure_starts(starts, &mut Walk::new(Cancel::new(), claimed)).unwrap()
}

impl Measured {
    fn group(&self, kind: DiskUseKind) -> &DiskUseGroup {
        self.groups.iter().find(|group| group.kind == kind).unwrap()
    }

    fn checkout(&self, path: &str) -> &CheckoutDiskUse {
        self.checkouts
            .iter()
            .find(|checkout| checkout.path == path)
            .unwrap()
    }
}

#[tokio::test]
async fn counts_a_file_shared_with_a_package_cache_only_there() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "node_modules\n").await;

    write(&home.path(".npm/stone"), LARGE);
    write(&format!("{plum}/node_modules/own"), LARGE / 2);
    fs::hard_link(
        home.path(".npm/stone"),
        format!("{plum}/node_modules/stone"),
    )
    .unwrap();

    let measured = measure_now(folders(&home, vec![checkout]));
    let caches = measured.group(DiskUseKind::PackageCaches);
    let rebuildable = measured.group(DiskUseKind::Rebuildable);

    assert_eq!(caches.parts[0].name, "npm");
    assert!(caches.bytes >= LARGE_BYTES);
    assert_eq!(rebuildable.parts[0].name, "node_modules");
    assert!((LARGE_BYTES / 2..LARGE_BYTES).contains(&rebuildable.bytes));
    assert_eq!(
        measured.checkout(&plum).rebuildable_bytes,
        rebuildable.bytes
    );
}

#[tokio::test]
async fn a_hard_link_outside_the_scan_counts_towards_size_but_not_private_space() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "node_modules\n").await;
    write(&home.path("elsewhere/shared"), LARGE);
    write(&format!("{plum}/node_modules/own"), LARGE / 2);
    fs::hard_link(
        home.path("elsewhere/shared"),
        format!("{plum}/node_modules/shared"),
    )
    .unwrap();
    let disk = HomeDisk::read(&home.path(""));
    let (mut starts, claimed) = Starts::claim(folders(&home, vec![checkout.clone()]), &disk);
    starts.shares_blocks = false;
    let measured = measure_starts(starts, &mut Walk::new(Cancel::new(), claimed)).unwrap();
    let copy = measured.checkout(&plum);
    assert!(copy.rebuildable_bytes >= LARGE_BYTES + LARGE_BYTES / 2);
    assert!(
        copy.private_rebuildable_bytes
            .is_some_and(|size| (LARGE_BYTES / 2..LARGE_BYTES).contains(&size))
    );
    assert!(
        copy.private_bytes
            .is_some_and(|size| size <= copy.bytes - LARGE_BYTES)
    );

    let (mut starts, claimed) = Starts::claim(folders(&home, vec![checkout]), &disk);
    starts.shares_blocks = true;
    let measured = measure_starts(starts, &mut Walk::new(Cancel::new(), claimed)).unwrap();
    assert_eq!(measured.checkout(&plum).private_bytes, None);
    assert_eq!(measured.checkout(&plum).private_rebuildable_bytes, None);
}

#[tokio::test]
async fn a_failed_ignore_check_leaves_the_estimate_unknown() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "node_modules\n").await;
    write(&format!("{plum}/node_modules/own"), LARGE);
    fs::write(format!("{plum}/.git/index"), "invalid").unwrap();
    let measured = measure_now(folders(&home, vec![checkout]));
    let copy = measured.checkout(&plum);
    assert!(copy.incomplete);
    assert!(copy.bytes >= LARGE_BYTES);
    assert_eq!(copy.private_rebuildable_bytes, None);
    let repositories = measured.group(DiskUseKind::Repositories);
    let rebuildable = measured.group(DiskUseKind::Rebuildable);
    assert!(repositories.incomplete && rebuildable.incomplete);
    assert!(repositories.bytes <= copy.bytes - LARGE_BYTES);
    assert_eq!(rebuildable.bytes, 0);
}

#[tokio::test]
async fn counts_a_build_folder_as_rebuildable_only_when_git_ignores_it() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");

    write(&format!("{plum}/build/recipe"), LARGE);

    let checkout = repository(&plum, "dist\n").await;

    write(&format!("{plum}/packages/jam é/dist/jar"), LARGE);

    let measured = measure_now(folders(&home, vec![checkout]));
    let rebuildable = measured.group(DiskUseKind::Rebuildable);
    let names: Vec<&str> = rebuildable
        .parts
        .iter()
        .map(|part| part.name.as_str())
        .collect();

    assert_eq!(names, ["dist"]);
    assert!((LARGE_BYTES..LARGE_BYTES * 2).contains(&rebuildable.bytes));
    assert!(measured.group(DiskUseKind::Repositories).bytes >= LARGE_BYTES);
}

#[tokio::test]
async fn counts_a_worktree_inside_its_repository_once() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let main = repository(&plum, "/.worktrees\n").await;
    let topic = format!("{plum}/.worktrees/topic");

    git(&plum, &["worktree", "add", "-q", "-b", "topic", &topic]).await;
    write(&format!("{topic}/crate"), LARGE);

    let linked = locate_checkout(&topic).await.unwrap();
    let measured = measure_now(folders(&home, vec![main, linked]));

    assert!(measured.checkout(&plum).bytes < LARGE_BYTES);
    assert!(measured.checkout(&topic).bytes >= LARGE_BYTES);
    assert_eq!(
        measured.group(DiskUseKind::Repositories).parts[0].name,
        "Worktrees"
    );
}

#[tokio::test]
async fn never_follows_a_link_out_of_a_folder() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "").await;

    write(&home.path("private/letters"), LARGE);
    symlink(home.path("private"), format!("{plum}/folder")).unwrap();
    symlink(home.path("private/letters"), format!("{plum}/file")).unwrap();

    let measured = measure_now(folders(&home, vec![checkout]));

    assert!(measured.checkout(&plum).bytes < LARGE_BYTES);
}

#[tokio::test]
async fn measures_neither_a_linked_cache_nor_a_place_that_holds_the_whole_home_folder() {
    let home = Sandbox::new();

    write(&home.path("letters/private"), LARGE);
    symlink(home.path("letters"), home.path(".npm")).unwrap();

    let measured = measure_now(MeasuredFolders {
        sessions: vec![Place {
            name: "Codex",
            path: home.path("").into(),
        }],
        ..folders(&home, Vec::new())
    });

    assert_eq!(measured.group(DiskUseKind::PackageCaches).bytes, 0);
    assert_eq!(measured.group(DiskUseKind::Sessions).bytes, 0);
}

#[tokio::test]
async fn says_when_a_folder_could_not_be_read() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "").await;
    let locked = format!("{plum}/locked");

    fs::create_dir(&locked).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();

    let reads_everything = fs::read_dir(&locked).is_ok();
    let measured = measure_now(folders(&home, vec![checkout]));

    fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();

    assert_eq!(measured.checkout(&plum).incomplete, !reads_everything);
    if !reads_everything {
        assert_eq!(measured.checkout(&plum).private_bytes, None);
        assert_eq!(measured.checkout(&plum).private_rebuildable_bytes, None);
    }

    for kind in [DiskUseKind::Repositories, DiskUseKind::Rebuildable] {
        assert_eq!(measured.group(kind).incomplete, !reads_everything);
    }
}

#[tokio::test]
async fn says_when_a_place_could_not_be_reached() {
    let home = Sandbox::new();
    let locked = home.path(".cargo");

    write(&home.path(".cargo/registry/crate"), LARGE);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();

    let reads_everything = fs::read_dir(&locked).is_ok();
    let measured = measure_now(folders(&home, Vec::new()));

    fs::set_permissions(&locked, fs::Permissions::from_mode(0o700)).unwrap();

    assert_eq!(
        measured.group(DiskUseKind::PackageCaches).incomplete,
        !reads_everything
    );
}

#[tokio::test]
async fn leaves_out_a_repository_that_holds_the_whole_home_folder() {
    let home = Sandbox::new();

    write(&home.path("letters"), LARGE);

    let settings = repository(home.path("").trim_end_matches('/'), "").await;
    let measured = measure_now(folders(&home, vec![settings]));
    let repositories = measured.group(DiskUseKind::Repositories);

    assert!(measured.checkouts.is_empty());
    assert_eq!((repositories.bytes, repositories.incomplete), (0, true));
}

#[tokio::test]
async fn dates_a_copy_by_its_newest_file_deletion_or_last_commit() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "").await;
    let now = SystemTime::now();
    let set_modified = |path: &str, modified: SystemTime| {
        File::options()
            .append(true)
            .create(true)
            .open(format!("{plum}/{path}"))
            .unwrap()
            .set_modified(modified)
            .unwrap();
    };
    let set_folder_modified =
        |modified: SystemTime| File::open(&plum).unwrap().set_modified(modified).unwrap();
    let days_ago = |measured: Measured| {
        let changed_at = measured.checkout(&plum).changed_at.unwrap().millis() / 1000;
        let changed_at = SystemTime::UNIX_EPOCH + Duration::from_secs(changed_at as u64);

        (changed_at.elapsed().unwrap().as_secs_f64() / DAY.as_secs_f64()).round()
    };

    set_modified(".gitignore", now - DAY * 40);
    set_modified(".DS_Store", now);
    set_modified("from-the-future", now + DAY * 40);
    set_modified(".git/logs/HEAD", now - DAY * 50);
    set_folder_modified(now - DAY * 45);

    assert_eq!(
        days_ago(measure_now(folders(&home, vec![checkout.clone()]))),
        40.0
    );

    set_modified(".git/logs/HEAD", now - DAY * 3);

    assert_eq!(
        days_ago(measure_now(folders(&home, vec![checkout.clone()]))),
        3.0
    );

    fs::remove_file(format!("{plum}/from-the-future")).unwrap();

    assert_eq!(days_ago(measure_now(folders(&home, vec![checkout]))), 0.0);
}

#[tokio::test]
async fn stops_when_asked() {
    let home = Sandbox::new();
    let checkout = repository(&home.path("Projects/plum"), "").await;
    let folders = folders(&home, vec![checkout]);
    let disk = HomeDisk::read(&folders.home);
    let (starts, claimed) = Starts::claim(folders, &disk);
    let stop = Cancel::new();

    stop.cancel();

    assert!(measure_starts(starts, &mut Walk::new(stop, claimed)).is_err());
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn counts_a_cloned_file_once_and_what_changed_in_each_copy() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "node_modules\n").await;
    let clone = |name: &str| {
        let copied = std::process::Command::new("cp")
            .args(["-c", &home.path(".npm/stone"), &format!("{plum}/{name}")])
            .status()
            .unwrap();

        assert!(copied.success());
    };

    write(&home.path(".npm/stone"), LARGE);
    clone("untouched");
    clone("grown");
    std::io::Write::write_all(
        &mut File::options()
            .append(true)
            .open(format!("{plum}/grown"))
            .unwrap(),
        &vec![7; LARGE / 2],
    )
    .unwrap();

    let measured = measure_now(folders(&home, vec![checkout]));
    let copy = measured.checkout(&plum).bytes;

    assert!(measured.group(DiskUseKind::PackageCaches).bytes >= LARGE_BYTES);
    assert!((LARGE_BYTES / 2..LARGE_BYTES).contains(&copy), "{copy}");
    assert!(
        measured
            .checkout(&plum)
            .private_bytes
            .is_some_and(|private| (LARGE_BYTES / 2..LARGE_BYTES).contains(&private))
    );
}

#[tokio::test]
async fn refresh_reuses_unchanged_checkouts_and_detects_ignored_builds_and_git_changes() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let pear = home.path("Projects/pear");
    let checkouts = vec![
        repository(&plum, "node_modules\n").await,
        repository(&pear, "").await,
    ];
    let disk = HomeDisk::read(&home.path(""));
    let start = || Starts::claim(folders(&home, checkouts.clone()), &disk);
    write(&format!("{plum}/node_modules/beet"), LARGE);
    let (starts, claimed) = start();
    let mut walk = Walk::new(Cancel::new(), claimed);
    let before = measure_starts(starts, &mut walk).unwrap();
    let stamps = HashMap::from([
        (PathBuf::from(&plum), DiskStamp::default()),
        (PathBuf::from(&pear), DiskStamp::default()),
    ]);
    let snapshot = Snapshot {
        measured_at: Utc::now(),
        containers: None,
        readings: walk.readings,
        started: SystemTime::now(),
        checkouts: stamps.clone(),
    };
    assert!(snapshot.changed(&stamps).is_empty());
    let mut changed = stamps.clone();
    changed.get_mut(Path::new(&pear)).unwrap().changed_at = Some(std::time::Instant::now());
    assert_eq!(
        snapshot.changed(&changed),
        HashSet::from([PathBuf::from(&pear)])
    );
    write(&format!("{plum}/node_modules/new"), LARGE);
    File::open(format!("{plum}/node_modules"))
        .unwrap()
        .set_modified(snapshot.started + Duration::from_secs(2))
        .unwrap();
    let dirty = snapshot.changed(&stamps);
    assert_eq!(dirty, HashSet::from([PathBuf::from(&plum)]));
    let (starts, claimed) = start();
    let mut next = Walk::new(Cancel::new(), claimed);
    next.reuse(&snapshot.readings, &dirty);
    let after = measure_starts(starts, &mut next).unwrap();
    assert!(
        after.checkout(&plum).rebuildable_bytes
            >= before.checkout(&plum).rebuildable_bytes + LARGE_BYTES
    );
    let untouched = Path::new(&pear);
    assert!(Arc::ptr_eq(
        &next.readings[untouched],
        &snapshot.readings[untouched]
    ));
}

#[tokio::test]
async fn a_removed_working_copy_releases_its_shared_files_to_the_next_copy() {
    let home = Sandbox::new();
    let pear = home.path("Projects/pear");
    let plum = home.path("Projects/plum");
    let first = repository(&pear, "").await;
    let second = repository(&plum, "").await;
    write(&format!("{pear}/shared"), LARGE);
    fs::hard_link(format!("{pear}/shared"), format!("{plum}/shared")).unwrap();
    let disk = HomeDisk::read(&home.path(""));
    let (starts, claimed) = Starts::claim(folders(&home, vec![first, second.clone()]), &disk);
    let mut walk = Walk::new(Cancel::new(), claimed);
    let before = measure_starts(starts, &mut walk).unwrap();
    let (starts, claimed) = Starts::claim(folders(&home, vec![second]), &disk);
    let mut next = Walk::new(Cancel::new(), claimed);
    next.reuse(&walk.readings, &HashSet::from([PathBuf::from(&pear)]));
    let after = measure_starts(starts, &mut next).unwrap();
    assert_eq!(after.checkouts.len(), 1);
    assert_eq!(
        after.checkout(&plum).bytes,
        before.checkout(&plum).bytes + LARGE_BYTES
    );
}

#[tokio::test]
async fn refreshing_a_new_link_to_a_previously_private_package_counts_the_file_once() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "node_modules\n").await;
    let disk = HomeDisk::read(&home.path(""));
    let start = || Starts::claim(folders(&home, vec![checkout.clone()]), &disk);
    write(&home.path(".npm/stone"), LARGE);
    let (starts, claimed) = start();
    let mut walk = Walk::new(Cancel::new(), claimed);
    measure_starts(starts, &mut walk).unwrap();
    fs::create_dir_all(format!("{plum}/node_modules")).unwrap();
    fs::hard_link(
        home.path(".npm/stone"),
        format!("{plum}/node_modules/stone"),
    )
    .unwrap();
    let (starts, claimed) = start();
    let mut next = Walk::new(Cancel::new(), claimed);
    next.reuse(&walk.readings, &HashSet::from([PathBuf::from(&plum)]));
    let after = measure_starts(starts, &mut next).unwrap();
    let full = measure_now(folders(&home, vec![checkout]));
    assert_eq!(after.checkout(&plum).bytes, full.checkout(&plum).bytes);
    assert_eq!(
        after.group(DiskUseKind::Rebuildable).bytes,
        full.group(DiskUseKind::Rebuildable).bytes
    );
}

#[tokio::test]
async fn restoring_a_working_copy_removes_its_size_from_trash_on_refresh() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let trash = home.path("trash/plum");
    repository(&trash, "").await;
    write(&format!("{trash}/large"), LARGE);
    let disk = HomeDisk::read(&home.path(""));
    let (starts, claimed) = Starts::claim(folders(&home, vec![]), &disk);
    let mut walk = Walk::new(Cancel::new(), claimed);
    let before = measure_starts(starts, &mut walk).unwrap();
    assert!(before.group(DiskUseKind::Trash).bytes >= LARGE_BYTES);
    fs::create_dir_all(home.path("Projects")).unwrap();
    fs::rename(&trash, &plum).unwrap();
    let checkout = locate_checkout(&plum).await.unwrap();
    let (starts, claimed) = Starts::claim(folders(&home, vec![checkout.clone()]), &disk);
    let mut next = Walk::new(Cancel::new(), claimed);
    next.reuse(&walk.readings, &HashSet::from([PathBuf::from(&plum)]));
    let after = measure_starts(starts, &mut next).unwrap();
    let full = measure_now(folders(&home, vec![checkout]));
    assert_eq!(
        after.group(DiskUseKind::Trash).bytes,
        full.group(DiskUseKind::Trash).bytes
    );
    assert_eq!(after.checkout(&plum).bytes, full.checkout(&plum).bytes);
}

#[tokio::test]
async fn appending_to_an_untracked_file_refreshes_a_copy_even_if_git_status_stays_the_same() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "").await;
    let file = format!("{plum}/notes");
    write(&file, 1024);
    let before = crate::git::read_git_status(&checkout).await.unwrap();
    let disk = HomeDisk::read(&home.path(""));
    let (starts, claimed) = Starts::claim(folders(&home, vec![checkout.clone()]), &disk);
    let mut walk = Walk::new(Cancel::new(), claimed);
    measure_starts(starts, &mut walk).unwrap();
    let stamps = HashMap::from([(
        PathBuf::from(&plum),
        DiskStamp {
            changed_at: None,
            edited: before.untracked.items.clone().into(),
        },
    )]);
    let snapshot = Snapshot {
        measured_at: Utc::now(),
        containers: None,
        readings: walk.readings,
        started: SystemTime::now(),
        checkouts: stamps.clone(),
    };
    assert!(snapshot.changed(&stamps).is_empty());
    let mut notes = File::options().append(true).open(file).unwrap();
    std::io::Write::write_all(&mut notes, &vec![42; LARGE]).unwrap();
    notes
        .set_modified(snapshot.started + Duration::from_secs(1))
        .unwrap();
    assert_eq!(
        crate::git::read_git_status(&checkout)
            .await
            .unwrap()
            .untracked,
        before.untracked
    );
    assert_eq!(
        snapshot.changed(&stamps),
        HashSet::from([PathBuf::from(&plum)])
    );
}

#[tokio::test]
async fn swapping_a_working_copy_for_a_trashed_copy_at_the_same_path_updates_both_totals() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let trash = home.path("trash/plum");
    let small = repository(&plum, "").await;
    repository(&trash, "").await;
    write(&format!("{trash}/large"), LARGE);
    let disk = HomeDisk::read(&home.path(""));
    let (starts, claimed) = Starts::claim(folders(&home, vec![small]), &disk);
    let mut walk = Walk::new(Cancel::new(), claimed);
    measure_starts(starts, &mut walk).unwrap();
    let stamps = HashMap::from([(PathBuf::from(&plum), DiskStamp::default())]);
    let snapshot = Snapshot {
        measured_at: Utc::now(),
        containers: None,
        readings: walk.readings,
        started: SystemTime::now(),
        checkouts: stamps.clone(),
    };
    fs::rename(&plum, home.path("trash/small")).unwrap();
    fs::rename(&trash, &plum).unwrap();
    let large = locate_checkout(&plum).await.unwrap();
    let (starts, claimed) = Starts::claim(folders(&home, vec![large.clone()]), &disk);
    let mut next = Walk::new(Cancel::new(), claimed);
    next.reuse(&snapshot.readings, &snapshot.changed(&stamps));
    let after = measure_starts(starts, &mut next).unwrap();
    let full = measure_now(folders(&home, vec![large]));
    assert_eq!(after.checkout(&plum).bytes, full.checkout(&plum).bytes);
    assert_eq!(
        after.group(DiskUseKind::Trash).bytes,
        full.group(DiskUseKind::Trash).bytes
    );
}
