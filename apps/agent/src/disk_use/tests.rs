use std::fs::{self, File};
use std::io::Write;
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
    let mut file = File::create(path).unwrap();
    file.write_all(&vec![7; length]).unwrap();
    #[cfg(target_os = "macos")]
    file.sync_all().unwrap();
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

async fn measure_now(folders: MeasuredFolders) -> Measured {
    let disk = HomeDisk::read(&folders.home);
    let (starts, claimed) = Starts::claim(folders, &disk);

    measure_starts(starts, &mut Walk::new(Cancel::new(), claimed))
        .await
        .unwrap()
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

    let measured = measure_now(folders(&home, vec![checkout])).await;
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
    let measured = measure_starts(starts, &mut Walk::new(Cancel::new(), claimed))
        .await
        .unwrap();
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
    let measured = measure_starts(starts, &mut Walk::new(Cancel::new(), claimed))
        .await
        .unwrap();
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
    let measured = measure_now(folders(&home, vec![checkout])).await;
    let copy = measured.checkout(&plum);
    assert!(copy.incomplete);
    assert!(copy.cleanup.is_none());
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

    let measured = measure_now(folders(&home, vec![checkout])).await;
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
    let measured = measure_now(folders(&home, vec![main, linked])).await;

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

    let measured = measure_now(folders(&home, vec![checkout])).await;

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
    })
    .await;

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
    let measured = measure_now(folders(&home, vec![checkout])).await;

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
    let measured = measure_now(folders(&home, Vec::new())).await;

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
    let measured = measure_now(folders(&home, vec![settings])).await;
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
        days_ago(measure_now(folders(&home, vec![checkout.clone()])).await),
        40.0
    );

    set_modified(".git/logs/HEAD", now - DAY * 3);

    assert_eq!(
        days_ago(measure_now(folders(&home, vec![checkout.clone()])).await),
        3.0
    );

    fs::remove_file(format!("{plum}/from-the-future")).unwrap();

    assert_eq!(
        days_ago(measure_now(folders(&home, vec![checkout])).await),
        0.0
    );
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

    assert!(
        measure_starts(starts, &mut Walk::new(stop, claimed))
            .await
            .is_err()
    );
}

#[cfg(target_os = "macos")]
fn clone_file(source: &str, destination: &str) {
    let copied = std::process::Command::new("cp")
        .args(["-c", source, destination])
        .status()
        .unwrap();
    assert!(copied.success());
}

#[cfg(target_os = "macos")]
#[test]
fn a_sparse_clone_counts_only_its_new_blocks() {
    let home = Sandbox::new();
    let checkout = home.path("checkout");
    let path = home.path("checkout/sparse");
    fs::create_dir(&checkout).unwrap();
    write(&home.path("source"), LARGE);
    clone_file(&home.path("source"), &path);
    let mut file = File::options().append(true).open(path).unwrap();
    file.write_all(&vec![7; LARGE]).unwrap();
    file.set_len(64 * LARGE_BYTES).unwrap();
    file.sync_all().unwrap();

    let mut walk = Walk::new(Cancel::new(), HashSet::new());
    let found = walk.measure_checkout(Path::new(&checkout)).unwrap();
    assert!((LARGE_BYTES..LARGE_BYTES * 2).contains(&found.bytes));
    assert!(!found.private_size_unknown);
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn counts_a_cloned_file_once_and_what_changed_in_each_copy() {
    let home = Sandbox::new();
    let plum = home.path("Projects/plum");
    let checkout = repository(&plum, "node_modules\n").await;
    write(&home.path(".npm/stone"), LARGE);
    clone_file(&home.path(".npm/stone"), &format!("{plum}/untouched"));
    clone_file(&home.path(".npm/stone"), &format!("{plum}/grown"));
    let mut grown = File::options()
        .append(true)
        .open(format!("{plum}/grown"))
        .unwrap();
    grown.write_all(&vec![7; LARGE / 2]).unwrap();
    grown.sync_all().unwrap();

    let measured = measure_now(folders(&home, vec![checkout])).await;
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

#[cfg(target_os = "linux")]
#[tokio::test]
async fn the_final_check_reads_mapped_files_again_even_when_timestamps_match() {
    use std::os::fd::AsRawFd;
    for linked in [false, true] {
        let home = Sandbox::new();
        let root = home.path("Projects/plum");
        repository(&root, "target/\n").await;
        let path = home.path("Projects/plum/target/report");
        write(&path, 1);
        if linked {
            fs::hard_link(&path, home.path("Projects/plum/target/alias")).unwrap();
        }
        let file = File::options().read(true).write(true).open(&path).unwrap();
        let address = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                1,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_SHARED,
                file.as_raw_fd(),
                0,
            )
        };
        assert_ne!(address, libc::MAP_FAILED);
        drop(file);
        let byte = address.cast::<u8>();
        unsafe { byte.write_volatile(1) };
        let scan = build_folders(&root, HashSet::new()).await.unwrap();
        assert!(scan.has_writable_mapping);
        assert_eq!(scan.folders.len(), 1);
        assert!(scan.unchanged(&root, &scan.folders).await);
        unsafe {
            byte.write_volatile(2);
            assert_eq!(libc::munmap(address, 1), 0);
        }
        assert!(!scan.unchanged(&root, &scan.folders).await);
    }
}
