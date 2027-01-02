use std::fs;
use std::os::unix::fs::symlink;

use base64::Engine;

use std::collections::HashSet;

use super::reading::{Problem, identity, left_out, list, read};
use super::shared::{Chooser, Removal, SharedFolders};
use crate::test_support::Sandbox;
use crate::transfer::access::Root;

fn names(root: &Root, path: &str) -> Vec<String> {
    list(root, path, 0, &HashSet::new())
        .unwrap()
        .entries
        .into_iter()
        .map(|entry| entry.name)
        .collect()
}

fn contents(root: &Root, path: &str) -> Result<Vec<u8>, Problem> {
    read(root, path, 0, None, &HashSet::new()).map(|piece| {
        base64::engine::general_purpose::STANDARD
            .decode(piece.bytes)
            .unwrap()
    })
}

#[test]
fn lists_folders_first_and_leaves_out_hidden_secret_build_and_linked_entries() {
    let home = Sandbox::new();
    fs::create_dir_all(home.path("shared/Plans")).unwrap();
    fs::create_dir_all(home.path("shared/.git")).unwrap();
    fs::create_dir_all(home.path("shared/node_modules/left-pad")).unwrap();
    fs::create_dir_all(home.path("outside")).unwrap();
    fs::write(home.path("shared/package.json"), "{}").unwrap();
    fs::write(home.path("shared/node_modules/.modules.yaml"), "").unwrap();
    fs::write(home.path("shared/report.pdf"), "pdf").unwrap();
    fs::write(home.path("shared/Budget.csv"), "a,b").unwrap();
    fs::write(home.path("shared/.env"), "TOKEN=1").unwrap();
    fs::write(home.path("shared/id_ed25519"), "key").unwrap();
    fs::write(home.path("shared/server.pem"), "key").unwrap();
    fs::write(home.path("outside/private.txt"), "private").unwrap();
    symlink(home.path("outside"), home.path("shared/elsewhere")).unwrap();
    symlink(
        home.path("outside/private.txt"),
        home.path("shared/linked.txt"),
    )
    .unwrap();
    let root = Root::new(&home.path("shared")).unwrap();

    let page = list(&root, "", 0, &HashSet::new()).unwrap();

    assert_eq!(
        page.entries
            .iter()
            .map(|entry| (entry.name.as_str(), entry.size))
            .collect::<Vec<_>>(),
        [
            ("Plans", None),
            ("Budget.csv", Some(3)),
            ("package.json", Some(2)),
            ("report.pdf", Some(3)),
        ]
    );
    assert_eq!(page.next, None);
    assert!(page.entries[0].modified.ends_with('Z'));
}

#[test]
fn refuses_every_way_out_of_the_shared_folder() {
    let home = Sandbox::new();
    fs::create_dir_all(home.path("shared/Plans")).unwrap();
    fs::create_dir_all(home.path("shared/.ssh")).unwrap();
    fs::create_dir_all(home.path("outside")).unwrap();
    fs::write(home.path("shared/Plans/roadmap.md"), "# Roadmap").unwrap();
    fs::write(home.path("shared/.ssh/config"), "Host *").unwrap();
    fs::write(home.path("shared/.env"), "TOKEN=1").unwrap();
    fs::write(home.path("outside/private.txt"), "private").unwrap();
    symlink(home.path("outside"), home.path("shared/elsewhere")).unwrap();
    symlink(
        home.path("outside/private.txt"),
        home.path("shared/linked.txt"),
    )
    .unwrap();
    let root = Root::new(&home.path("shared")).unwrap();

    assert_eq!(contents(&root, "Plans/roadmap.md").unwrap(), b"# Roadmap");
    for path in [
        "../outside/private.txt",
        "Plans/../../outside/private.txt",
        "elsewhere/private.txt",
        "linked.txt",
        ".env",
        ".ssh/config",
        "Plans",
        "Plans/missing.md",
        "",
    ] {
        assert_eq!(contents(&root, path), Err(Problem::Missing), "{path}");
    }
    for path in ["..", "elsewhere", ".ssh", "Plans/roadmap.md", "/etc"] {
        assert_eq!(
            list(&root, path, 0, &HashSet::new()),
            Err(Problem::Missing),
            "{path}"
        );
    }
}

#[test]
fn a_folder_swapped_for_a_link_after_sharing_is_not_read() {
    let home = Sandbox::new();
    fs::create_dir_all(home.path("shared")).unwrap();
    fs::create_dir_all(home.path("outside")).unwrap();
    fs::write(home.path("outside/private.txt"), "private").unwrap();
    let root = Root::new(&home.path("shared")).unwrap();

    fs::remove_dir(home.path("shared")).unwrap();
    symlink(home.path("outside"), home.path("shared")).unwrap();

    assert_eq!(list(&root, "", 0, &HashSet::new()), Err(Problem::Missing));
    assert_eq!(contents(&root, "private.txt"), Err(Problem::Missing));
}

#[test]
fn reads_a_file_in_pieces_and_stops_when_it_changes() {
    let home = Sandbox::new();
    fs::create_dir_all(home.path("shared")).unwrap();
    let written: Vec<u8> = (0..super::reading::PIECE_BYTES + 10)
        .map(|index| (index % 251) as u8)
        .collect();
    fs::write(home.path("shared/model.stl"), &written).unwrap();
    let root = Root::new(&home.path("shared")).unwrap();
    let decode = |bytes: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(bytes)
            .unwrap()
    };

    let first = read(&root, "model.stl", 0, None, &HashSet::new()).unwrap();
    let second = read(
        &root,
        "model.stl",
        super::reading::PIECE_BYTES as u64,
        Some(&first.stamp),
        &HashSet::new(),
    )
    .unwrap();

    assert_eq!(first.size, written.len() as u64);
    assert_eq!(
        [decode(&first.bytes), decode(&second.bytes)].concat(),
        written
    );

    fs::write(home.path("shared/model.stl.new"), "replaced").unwrap();
    fs::rename(
        home.path("shared/model.stl.new"),
        home.path("shared/model.stl"),
    )
    .unwrap();

    assert_eq!(
        read(&root, "model.stl", 0, Some(&first.stamp), &HashSet::new()),
        Err(Problem::Changed)
    );
}

#[test]
fn pages_a_long_folder() {
    let home = Sandbox::new();
    fs::create_dir_all(home.path("shared")).unwrap();
    for index in 0..501 {
        fs::write(home.path(&format!("shared/{index:04}.txt")), "").unwrap();
    }
    let root = Root::new(&home.path("shared")).unwrap();

    let first = list(&root, "", 0, &HashSet::new()).unwrap();
    let rest = list(&root, "", first.next.unwrap(), &HashSet::new()).unwrap();

    assert_eq!(first.entries.len(), 500);
    assert_eq!(names(&root, "")[0], "0000.txt");
    assert_eq!(rest.entries[0].name, "0500.txt");
    assert_eq!(rest.next, None);
}

#[test]
fn keeps_ordinary_documents_and_leaves_out_names_that_hold_secrets() {
    for name in ["Report.pdf", "notes.md", "dist", "Photo 1.jpeg", "out"] {
        assert!(!left_out(name), "{name}");
    }
    for name in [
        ".env",
        ".git",
        ".DS_Store",
        "id_rsa",
        "server.key",
        "cert.pem",
        "credentials.json",
        "..",
        "",
    ] {
        assert!(left_out(name), "{name}");
    }
}

#[test]
fn a_parent_folder_covers_every_folder_inside_it() {
    let home = Sandbox::new();
    fs::create_dir_all(home.path("Projects/site/docs")).unwrap();
    fs::create_dir_all(home.path("Projects/site-old")).unwrap();
    fs::create_dir_all(home.path("Music")).unwrap();
    symlink(home.path("Projects"), home.path("work")).unwrap();
    let mut shared = SharedFolders::default();
    shared.allow(&home.path("work"), Chooser::Machine).unwrap();

    let inside = |folder: &str| {
        shared
            .covering(&home.path(folder))
            .map(|found| found.inside)
    };

    assert_eq!(inside("Projects").as_deref(), Some(""));
    assert_eq!(inside("Projects/site/docs").as_deref(), Some("site/docs"));
    assert_eq!(inside("work/site").as_deref(), Some("site"));
    assert_eq!(inside("Music"), None);
    assert_eq!(inside("Projects-other"), None);
    assert_eq!(shared.paths(), [home.path("Projects"), home.path("work")]);
}

#[test]
fn removing_a_folder_a_parent_still_shows_changes_nothing() {
    let home = Sandbox::new();
    fs::create_dir_all(home.path("Projects/site")).unwrap();
    fs::create_dir_all(home.path("Projects/notes")).unwrap();
    let mut shared = SharedFolders::default();
    shared
        .allow(&home.path("Projects"), Chooser::Machine)
        .unwrap();
    shared
        .allow(&home.path("Projects/site"), Chooser::Machine)
        .unwrap();
    let both = [home.path("Projects"), home.path("Projects/site")];

    assert!(matches!(
        shared.remove(&home.path("Projects/site")),
        Ok(Removal::Covered(parent)) if parent == home.path("Projects")
    ));
    assert_eq!(shared.roots(), both);
    assert!(shared.remove(&home.path("Projects/notes")).is_err());
    assert!(shared.remove(&home.path("Music")).is_err());
    assert_eq!(shared.roots(), both);
    assert!(matches!(
        shared.remove(&home.path("Projects")),
        Ok(Removal::Removed)
    ));
    assert!(matches!(
        shared.remove(&home.path("Projects/site")),
        Ok(Removal::Emptied)
    ));
    assert!(shared.is_empty());
}

#[test]
fn removing_a_link_that_now_points_elsewhere_removes_only_its_own_entry() {
    let home = Sandbox::new();
    fs::create_dir(home.path("photos")).unwrap();
    fs::create_dir(home.path("plans")).unwrap();
    symlink(home.path("photos"), home.path("work")).unwrap();
    let mut shared = SharedFolders::default();
    shared.allow(&home.path("work"), Chooser::Machine).unwrap();
    shared.allow(&home.path("plans"), Chooser::Machine).unwrap();
    assert_eq!(shared.roots(), [home.path("photos"), home.path("plans")]);
    fs::remove_file(home.path("work")).unwrap();
    symlink(home.path("plans"), home.path("work")).unwrap();

    assert!(matches!(
        shared.remove(&home.path("work")),
        Ok(Removal::Removed)
    ));
    assert_eq!(shared.roots(), [home.path("plans")]);
}

#[test]
fn the_home_folder_and_private_settings_cannot_be_shared() {
    let mut shared = SharedFolders::default();

    assert!(shared.allow("/", Chooser::Machine).is_err());
    assert!(
        shared
            .allow(&crate::paths::home(), Chooser::Machine)
            .is_err()
    );
    assert!(
        shared
            .allow(
                &crate::paths::join(&crate::paths::home(), ".ssh"),
                Chooser::Machine
            )
            .is_err()
    );
    assert!(shared.is_empty());
}

#[test]
fn the_hub_can_only_choose_folders_inside_the_home_folder() {
    let outside = Sandbox::new();
    fs::create_dir(outside.path("scratch")).unwrap();
    let mut shared = SharedFolders::default();

    assert!(shared.allow("/proc", Chooser::Hub).is_err());
    assert!(
        shared
            .allow(&outside.path("scratch"), Chooser::Hub)
            .is_err()
    );
    assert!(shared.is_empty());
    assert!(
        shared
            .allow(&outside.path("scratch"), Chooser::Machine)
            .is_ok()
    );
}

#[test]
fn a_folder_left_out_of_collection_is_refused_however_its_name_is_written() {
    let home = Sandbox::new();
    fs::create_dir_all(home.path("shared/Clients/acme")).unwrap();
    fs::create_dir_all(home.path("shared/plans")).unwrap();
    fs::write(home.path("shared/Clients/acme/contract.md"), "terms").unwrap();
    let root = Root::new(&home.path("shared")).unwrap();
    let kept = HashSet::from_iter(identity(home.path("shared/Clients")));

    assert_eq!(
        list(&root, "", 0, &kept)
            .unwrap()
            .entries
            .into_iter()
            .map(|entry| entry.name)
            .collect::<Vec<_>>(),
        ["plans"]
    );
    assert_eq!(list(&root, "Clients/acme", 0, &kept), Err(Problem::Missing));
    assert_eq!(
        read(&root, "Clients/acme/contract.md", 0, None, &kept).map(|piece| piece.size),
        Err(Problem::Missing)
    );
    assert_eq!(list(&root, "clients/ACME", 0, &kept), Err(Problem::Missing));
    assert_eq!(
        read(&root, "CLIENTS/acme/contract.md", 0, None, &kept).map(|piece| piece.size),
        Err(Problem::Missing)
    );
    assert_eq!(
        read(&root, "Clients/acme/contract.md", 0, None, &HashSet::new()).map(|piece| piece.size),
        Ok(5)
    );
}

#[test]
fn a_named_pipe_is_never_opened() {
    let home = Sandbox::new();
    fs::create_dir(home.path("shared")).unwrap();
    rustix::fs::mknodat(
        rustix::fs::CWD,
        home.path("shared/queue"),
        rustix::fs::FileType::Fifo,
        rustix::fs::Mode::from_raw_mode(0o600),
        0,
    )
    .unwrap();
    let root = Root::new(&home.path("shared")).unwrap();

    assert_eq!(names(&root, ""), Vec::<String>::new());
    assert_eq!(contents(&root, "queue"), Err(Problem::Missing));
}
