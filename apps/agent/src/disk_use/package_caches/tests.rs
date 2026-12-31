use std::fs;
use std::os::unix::fs::symlink;

use super::{programs::Program, *};
use crate::test_support::Sandbox;

pub(super) fn fixture(home: &Sandbox, tool: Tool) -> Program {
    let root = PathBuf::from(home.path(if tool == Tool::Go {
        "moved/go-build"
    } else {
        "pnpm/store/v11"
    }));
    fs::create_dir_all(&root).unwrap();
    let mut others = Vec::new();
    match tool {
        Tool::Go => {
            fs::write(
                root.join("README"),
                "This directory holds cached build artifacts from the Go build system.\n",
            )
            .unwrap();
            fs::create_dir(root.join("ab")).unwrap();
            fs::write(root.join(format!("ab/{}-a", "ab".repeat(32))), [42; 8192]).unwrap();
        }
        Tool::Pnpm => {
            fs::create_dir(root.join("files")).unwrap();
            fs::write(root.join("index.db"), [0; 4096]).unwrap();
            others.push(home.path("cache/pnpm").into());
            others.push(home.path("pnpm/package-manager-store").into());
        }
    }
    Program {
        tool,
        home: home.path("").into(),
        binary: home.path("binary").into(),
        version: "12.31.0".into(),
        root,
        others,
        identity: (0, 0),
    }
}

#[test]
fn review_covers_the_same_folders_and_binary_across_installs() {
    let home = Sandbox::new();
    let mut program = fixture(&home, Tool::Pnpm);
    let scan = |program: &Program| folders::measure(program, &Cancel::new()).unwrap();
    let first = scan(&program);
    assert_eq!(first.stamp, scan(&program).stamp);
    fs::create_dir_all(&program.others[0]).unwrap();
    fs::write(program.others[0].join("metadata"), [1; 8192]).unwrap();
    let second = scan(&program);
    assert_eq!(first.bytes, second.bytes);
    assert_ne!(first.stamp, second.stamp);
    fs::write(program.root.join("index.db"), [1; 8192]).unwrap();
    let third = scan(&program);
    assert_eq!(second.stamp, third.stamp);
    fs::write(program.root.join("new-package"), "added").unwrap();
    fs::write(program.others[0].join("more-metadata"), "added").unwrap();
    assert_eq!(third.stamp, scan(&program).stamp);
    symlink(home.path("other"), program.root.join("links")).unwrap();
    assert!(!folders::ready(&program, &third.stamp, &Cancel::new()));
    fs::rename(program.root.join("links"), home.path("redirect")).unwrap();
    fs::rename(&program.others[0], home.path("old")).unwrap();
    fs::create_dir(&program.others[0]).unwrap();
    assert_ne!(third.stamp, scan(&program).stamp);
    let third = scan(&program);
    program.identity.1 += 1;
    assert_ne!(third.stamp, scan(&program).stamp);
    let stop = Cancel::new();
    stop.cancel();
    assert!(folders::measure(&program, &stop).is_none());
}

#[test]
fn a_go_cache_needs_the_marker_and_contains_only_build_artifacts_in_its_buckets() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Go);
    let stop = Cancel::new();
    let first = folders::measure(&program, &stop).unwrap();
    fs::create_dir(program.root.join("fuzz")).unwrap();
    fs::write(program.root.join("fuzz/input"), [1; 8192]).unwrap();
    assert_eq!(
        first.bytes,
        folders::measure(&program, &stop).unwrap().bytes
    );
    fs::write(program.root.join("ab/notes"), "keep").unwrap();
    assert!(folders::check_go(&program.root, &stop).is_none());
    assert!(folders::measure(&program, &stop).is_none());
    fs::write(program.root.join("README"), "other project").unwrap();
    assert!(!folders::safe(&program));
}

#[test]
fn rejects_a_redirected_root_a_nested_repo_and_overlapping_locations() {
    let home = Sandbox::new();
    let mut program = fixture(&home, Tool::Pnpm);
    let stop = Cancel::new();
    let original = program.others[0].clone();
    program.others[0] = program.root.join("files");
    assert!(folders::measure(&program, &stop).is_none());
    program.others[0] = original;
    symlink(&program.root, home.path("cache")).unwrap();
    assert!(folders::measure(&program, &stop).is_none());
    program.others[0] = home.path("new/pnpm").into();
    fs::create_dir_all(program.root.join("files/nested/.git")).unwrap();
    assert!(folders::measure(&program, &stop).is_none());
}

#[test]
fn only_the_agent_supplies_arguments_and_go_cannot_inherit_modcache_flags() {
    let home = Sandbox::new();
    for tool in [Tool::Pnpm, Tool::Go] {
        let program = fixture(&home, tool);
        let command = program.cleanup();
        let command = command.as_std();
        assert_eq!(command.get_program(), program.binary);
        let args = command
            .get_args()
            .map(|arg| arg.to_str().unwrap())
            .collect::<Vec<_>>();
        match tool {
            Tool::Go => {
                assert_eq!(args, ["clean", "-cache"]);
                assert!(
                    command
                        .get_envs()
                        .any(|(key, value)| key == "GOENV" && value == Some("off".as_ref()))
                );
            }
            Tool::Pnpm => assert_eq!(
                args,
                [
                    "store",
                    "prune",
                    "--store-dir",
                    program.root.parent().unwrap().to_str().unwrap()
                ]
            ),
        }
    }
}

#[test]
fn go_would_also_remove_a_bucket_named_file_or_a_log_named_directory() {
    for name in ["fe", "log.txt"] {
        let home = Sandbox::new();
        let program = fixture(&home, Tool::Go);
        if name == "fe" {
            fs::write(program.root.join(name), "keep").unwrap();
        } else {
            fs::create_dir(program.root.join(name)).unwrap();
            fs::write(program.root.join(name).join("notes"), "keep").unwrap();
        }
        assert!(folders::measure(&program, &Cancel::new()).is_none());
    }
}

#[test]
fn go_run_caches_executables_in_a_directory_named_for_the_output() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Go);
    let stop = Cancel::new();
    let before = folders::measure(&program, &stop).unwrap();
    let folder = program.root.join(format!("ab/{}-d", "ab".repeat(32)));
    fs::create_dir(&folder).unwrap();
    let tool = folder.join("peach");
    fs::write(&tool, [42; 8192]).unwrap();
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(folders::measure(&program, &stop).unwrap().bytes > before.bytes);
    fs::write(folder.join("notes"), "keep").unwrap();
    assert!(folders::measure(&program, &stop).is_none());
}

#[test]
fn unsupported_pnpm_is_visible_but_blocked() {
    let home = Sandbox::new();
    let mut program = fixture(&home, Tool::Pnpm);
    for version in [
        "12.28.9",
        "12.29.0-rc.1",
        "13.0.0",
        "12.31",
        "12.31.x",
        "12.29.0",
        "12.30.1",
        "12.31.0",
        "12.100.2",
    ] {
        program.version = version.into();
        let cache = folders::measure(&program, &Cancel::new()).unwrap();
        assert_eq!(
            cache.blocked.is_none(),
            matches!(version, "12.29.0" | "12.30.1" | "12.31.0" | "12.100.2"),
            "{version}"
        );
        if cache.blocked.is_some() {
            assert!(!folders::ready(&program, &cache.stamp, &Cancel::new()));
        }
    }
    let next = home.path("pnpm/store/v12");
    fs::rename(&program.root, &next).unwrap();
    program.root = next.into();
    let cache = folders::measure(&program, &Cancel::new()).unwrap();
    assert!(cache.blocked.unwrap().contains("v11"));
    assert!(!folders::ready(&program, &cache.stamp, &Cancel::new()));
}

#[tokio::test]
async fn prune_after_an_install_while_pnpm_exec_node_is_running() {
    use std::os::unix::fs::PermissionsExt;
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Pnpm);
    fs::write(
        &program.binary,
        "#!/bin/sh\ntest \"$1 $2\" = 'store prune' && touch \"$HOME/pruned\"\n",
    )
    .unwrap();
    fs::set_permissions(&program.binary, fs::Permissions::from_mode(0o700)).unwrap();
    let stop = Cancel::new();
    let cache = folders::measure(&program, &stop).unwrap();
    fs::write(program.root.join("index.db"), [7; 8192]).unwrap();
    fs::create_dir_all(program.root.join("files/new")).unwrap();
    fs::write(program.root.join("files/new/package"), [0; 4096]).unwrap();
    let result = run_if_ready(
        program,
        &cache.stamp,
        &stop,
        "/usr/bin/pnpm exec node server.js",
    )
    .await;
    assert!(matches!(result, Outcome::Cleaned), "{result:?}");
    assert!(PathBuf::from(home.path("pruned")).exists());
}
