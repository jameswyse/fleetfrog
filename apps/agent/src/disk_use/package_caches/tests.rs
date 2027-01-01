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
        global_dir: (tool == Tool::Pnpm).then(|| home.path("pnpm/global").into()),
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
    assert!(folders::check_contents(&program, &stop).is_err());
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
    fs::write(
        program.root.join("files/nested/.git/HEAD"),
        "ref: refs/heads/main",
    )
    .unwrap();
    assert!(folders::measure(&program, &stop).unwrap().blocked.is_some());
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
fn a_log_that_go_did_not_write_blocks_cleaning_its_cache() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Go);
    let stop = Cancel::new();
    let log = program.root.join("log.txt");
    for written_by_go in [
        String::new(),
        format!("1519333200 miss {}\n", "ab".repeat(32)),
        format!("1519333200 put {0} {0} 8192\n", "ab".repeat(32)),
    ] {
        fs::write(&log, written_by_go).unwrap();
        assert_eq!(folders::measure(&program, &stop).unwrap().blocked, None);
        assert!(folders::check_contents(&program, &stop).is_ok());
    }

    fs::write(&log, "Tuesday: pruned the pears\n").unwrap();

    let blocked = folders::measure(&program, &stop).unwrap().blocked.unwrap();
    assert!(blocked.contains(log.to_str().unwrap()), "{blocked}");
    assert_eq!(folders::check_contents(&program, &stop), Err(blocked));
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
    fs::create_dir_all(program.root.join("files/ab")).unwrap();
    fs::write(
        program.root.join("files/ab").join("a".repeat(126)),
        [0; 4096],
    )
    .unwrap();
    let checked = folders::check_contents(&program, &stop).unwrap();
    let result = run_if_ready(
        program,
        checked,
        &cache.stamp,
        &stop,
        "/usr/bin/pnpm exec node server.js",
        || None,
    )
    .await;
    assert!(matches!(result, Outcome::Cleaned { .. }), "{result:?}");
    assert!(PathBuf::from(home.path("pruned")).exists());
}

#[tokio::test]
async fn reports_fresh_sizes_including_zero_but_never_unverified_sizes() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Go);
    let stop = Cancel::new();
    let reviewed = folders::measure(&program, &stop).unwrap();
    let bytes = |outcome: Outcome| match outcome {
        Outcome::Cleaned { now_bytes } | Outcome::Skipped { now_bytes, .. } => now_bytes,
        _ => panic!("{outcome:?}"),
    };
    let result =
        |outcome| with_current_size(outcome, program.clone(), &reviewed.stamp, &stop, || None);
    assert_eq!(bytes(result(skipped(BUSY)).await), Some(reviewed.bytes));
    fs::rename(program.root.join("ab"), home.path("old")).unwrap();
    assert_eq!(
        bytes(result(Outcome::Cleaned { now_bytes: None }).await),
        Some(0)
    );
    let scan = measure_both(
        || None,
        |_| std::future::ready(folders::measure(&program, &stop)),
    )
    .await;
    assert!(matches!(scan, Outcome::Measured { caches } if caches.is_empty()));
    let revoked = std::cell::Cell::new(false);
    let private = with_current_size(
        Outcome::Cleaned { now_bytes: None },
        program.clone(),
        &reviewed.stamp,
        &stop,
        || revoked.replace(true).then(|| skipped("Show repos")),
    )
    .await;
    assert_eq!(bytes(private), None);
    fs::rename(&program.root, home.path("previous")).unwrap();
    let _replacement = fixture(&home, Tool::Go);
    assert_eq!(bytes(result(skipped(CHANGED)).await), None);
}

#[test]
fn pnpm_checkout_added_after_review_blocks_cleanup() {
    for (name, file) in [
        ("cache/pnpm/metadata-v1.3/registry/basket", false),
        ("cache/pnpm/metadata-ff-v1.3/registry/basket", true),
        (
            "pnpm/store/v11/links/@/plum/1.0.0/hash/node_modules/basket",
            true,
        ),
        ("pnpm/store/v11/files/aa", false),
        ("pnpm/store/v11/crates/plum/1.0.0/hash", false),
        ("pnpm/store/v11/python-envs/plum/env-abc", true),
        ("pnpm/store/v11/dir-clone-cache/content/aa/hash", true),
        ("cache/pnpm/dlx/test/1", false),
        ("pnpm/package-manager-store/v11/links/test", true),
        ("pnpm/package-manager-store/v11/files/ab", false),
    ] {
        let home = Sandbox::new();
        let program = fixture(&home, Tool::Pnpm);
        let stop = Cancel::new();
        fs::create_dir_all(&program.others[0]).unwrap();
        fs::create_dir_all(&program.others[1]).unwrap();
        let reviewed = folders::measure(&program, &stop).unwrap();
        let checkout = PathBuf::from(home.path(name));
        fs::create_dir_all(&checkout).unwrap();
        if file {
            fs::write(checkout.join(".git"), "gitdir: elsewhere").unwrap();
        } else {
            fs::create_dir(checkout.join(".git")).unwrap();
            fs::write(checkout.join(".git/HEAD"), "ref: refs/heads/main").unwrap();
        }
        fs::write(checkout.join("notes"), "keep").unwrap();
        assert_eq!(folders::stamp(&program), Some(reviewed.stamp));
        let message = folders::measure(&program, &stop).unwrap().blocked.unwrap();
        assert_eq!(
            folders::check_contents(&program, &stop),
            Err(message.clone())
        );
        assert!(message.contains(checkout.to_str().unwrap()), "{message}");
        assert!(message.contains("Move"));
        assert!(message.contains("scan again"));
    }
}

#[test]
fn a_symlinked_git_marker_blocks_pruning_without_following_the_link() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Pnpm);
    let stop = Cancel::new();
    let cache = &program.others[0];
    fs::create_dir_all(cache).unwrap();
    let reviewed = folders::measure(&program, &stop).unwrap();
    let repo = cache.join("v12/metadata/https%3A+registry.example");
    fs::create_dir_all(&repo).unwrap();
    let git = PathBuf::from(home.path("gitdata"));
    fs::create_dir(&git).unwrap();
    fs::write(git.join("HEAD"), "ref: refs/heads/main").unwrap();
    symlink(&git, repo.join(".git")).unwrap();
    assert!(folders::ready(&program, &reviewed.stamp, &stop));
    let message = folders::check_contents(&program, &stop).unwrap_err();
    assert!(message.contains(repo.to_str().unwrap()));
    assert_eq!(
        folders::measure(&program, &stop).unwrap().blocked,
        Some(message.clone())
    );
    fs::rename(git, home.path("away")).unwrap();
    assert_eq!(
        folders::measure(&program, &stop).unwrap().blocked,
        Some(message.clone())
    );
    assert_eq!(folders::check_contents(&program, &stop), Err(message));
}

fn broken_git_link_in_bucket(home: &Sandbox, store: &str) -> (Program, String, PathBuf) {
    let program = fixture(home, Tool::Pnpm);
    fs::create_dir_all(&program.others[1]).unwrap();
    let reviewed = folders::measure(&program, &Cancel::new()).unwrap();
    let bucket = PathBuf::from(home.path(store)).join("v11/files/ab");
    fs::create_dir_all(&bucket).unwrap();
    symlink(home.path("offline"), bucket.join(".git")).unwrap();
    (program, reviewed.stamp, bucket)
}

#[test]
fn a_broken_git_link_in_a_file_bucket_marks_the_cache_as_blocked() {
    for store in ["pnpm/store", "pnpm/package-manager-store"] {
        let home = Sandbox::new();
        let (program, _, bucket) = broken_git_link_in_bucket(&home, store);
        let cache = folders::measure(&program, &Cancel::new()).unwrap();
        assert!(cache.blocked.unwrap().contains(bucket.to_str().unwrap()));
    }
}

#[test]
fn a_broken_git_link_in_a_file_bucket_added_after_review_blocks_pruning() {
    for store in ["pnpm/store", "pnpm/package-manager-store"] {
        let home = Sandbox::new();
        let (program, stamp, bucket) = broken_git_link_in_bucket(&home, store);
        let stop = Cancel::new();
        assert!(folders::ready(&program, &stamp, &stop));
        let message = folders::check_contents(&program, &stop).unwrap_err();
        assert!(message.contains(bucket.to_str().unwrap()));
    }
}

#[test]
fn a_git_link_in_a_parent_rules_out_the_cache_even_if_the_target_disappears() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Pnpm);
    let stop = Cancel::new();
    let reviewed = folders::measure(&program, &stop).unwrap();
    let git = home.path("gitdata");
    fs::create_dir(&git).unwrap();
    symlink(&git, home.path("pnpm/store/.git")).unwrap();
    assert!(folders::measure(&program, &stop).is_none());
    assert!(!folders::ready(&program, &reviewed.stamp, &stop));
    fs::rename(git, home.path("away")).unwrap();
    assert!(folders::measure(&program, &stop).is_none());
    assert!(!folders::ready(&program, &reviewed.stamp, &stop));
}

#[test]
fn a_real_pnpm_store_with_a_new_metadata_checkout_requires_moving_the_repo() {
    let Some(pnpm) = std::env::var_os("npm_execpath") else {
        return;
    };
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Pnpm);
    let cache = &program.others[0];
    let store = program.root.parent().unwrap();
    let stop = Cancel::new();
    let run = |args: &[&str]| {
        let output = std::process::Command::new(&pnpm)
            .current_dir(&program.home)
            .env_clear()
            .env("HOME", &program.home)
            .env("PNPM_HOME", home.path("pnpm"))
            .env("PNPM_CONFIG_STORE_DIR", store)
            .env("PNPM_CONFIG_CACHE_DIR", cache)
            .env("PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS", "false")
            .env("PNPM_CONFIG_OFFLINE", "true")
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    assert_eq!(PathBuf::from(run(&["store", "path"])), program.root);
    assert_eq!(PathBuf::from(run(&["config", "get", "cacheDir"])), *cache);
    fs::write(program.root.join("index.db"), []).unwrap();
    fs::create_dir_all(cache).unwrap();
    run(&["store", "prune"]);
    let reviewed = folders::measure(&program, &stop).unwrap();
    let repo = cache.join("metadata-v1.3/registry/plum");
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main").unwrap();
    fs::write(repo.join("notes"), "keep").unwrap();
    assert!(folders::ready(&program, &reviewed.stamp, &stop));
    let message = folders::check_contents(&program, &stop).unwrap_err();
    assert!(message.contains(repo.to_str().unwrap()));
    fs::rename(&repo, home.path("plum")).unwrap();
    folders::check_contents(&program, &stop).unwrap();
    run(&["store", "prune"]);
    assert_eq!(fs::read_to_string(home.path("plum/notes")).unwrap(), "keep");
}

#[test]
fn partial_git_metadata_in_a_published_crate_does_not_block_cleanup() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Pnpm);
    let stop = Cancel::new();
    let marker = program.root.join("crates/plum/1.0.0/hash/.git");
    fs::create_dir_all(marker.join("refs/heads")).unwrap();
    fs::write(marker.join("refs/heads/docs"), "partial").unwrap();
    assert!(folders::measure(&program, &stop).unwrap().blocked.is_none());
    folders::check_contents(&program, &stop).unwrap();
}

#[test]
fn package_caches_require_both_show_repos_and_cleanup() {
    let missing = |allowed_tiers| missing_permission(&AgentPolicy { allowed_tiers });
    assert_eq!(missing(vec![Tier::Cleanup]), Some(Tier::Repositories));
    assert_eq!(missing(vec![Tier::Repositories]), Some(Tier::Cleanup));
    assert_eq!(missing(vec![]), Some(Tier::Repositories));
    assert_eq!(missing(vec![Tier::Repositories, Tier::Cleanup]), None);
}

#[tokio::test]
async fn revoking_access_discards_scan_results_and_stops_further_measurement() {
    use std::cell::Cell;
    for last in [Tool::Pnpm, Tool::Go] {
        let home = Sandbox::new();
        let revoked = Cell::new(false);
        let result = measure_both(
            || revoked.get().then(|| skipped("Show repos")),
            |tool| {
                std::future::ready({
                    assert!(!revoked.get());
                    let cache = folders::measure(&fixture(&home, tool), &Cancel::new()).unwrap();
                    revoked.set(tool == last);
                    Some(cache)
                })
            },
        )
        .await;
        assert!(matches!(result, Outcome::Skipped { message, .. } if message == "Show repos"));
        assert!(revoked.get());
    }
}

#[tokio::test]
async fn revoking_cleanup_after_review_prevents_dispatch() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Pnpm);
    let stop = Cancel::new();
    let cache = folders::measure(&program, &stop).unwrap();
    let checked = folders::check_contents(&program, &stop).unwrap();
    let result = run_if_ready(
        program,
        checked,
        &cache.stamp,
        &stop,
        "/usr/bin/sleep 10",
        || Some(skipped("Show repos")),
    )
    .await;
    assert!(matches!(result, Outcome::Skipped { message, .. } if message == "Show repos"));
}

#[test]
fn pnpm_metadata_rejects_a_checkout_with_a_linked_head_and_a_bare_repository() {
    for bare in [false, true] {
        let home = Sandbox::new();
        let program = fixture(&home, Tool::Pnpm);
        let stop = Cancel::new();
        let cache = &program.others[0];
        fs::create_dir_all(cache).unwrap();
        let reviewed = folders::measure(&program, &stop).unwrap();
        let repo = cache.join("v12/metadata/https%3A+registry.example");
        if bare {
            fs::create_dir_all(repo.join("objects")).unwrap();
            fs::create_dir_all(repo.join("refs")).unwrap();
            fs::create_dir_all(repo.join("hooks")).unwrap();
            fs::write(repo.join("HEAD"), "ref: refs/heads/main").unwrap();
            fs::write(repo.join("hooks/pre-commit"), "keep").unwrap();
        } else {
            fs::create_dir_all(repo.join(".git/refs/heads")).unwrap();
            symlink("refs/heads/unborn", repo.join(".git/HEAD")).unwrap();
            fs::write(repo.join("plum.jsonl"), "keep").unwrap();
        }
        assert!(folders::ready(&program, &reviewed.stamp, &stop));
        let reason = folders::check_contents(&program, &stop).unwrap_err();
        assert!(reason.contains(repo.to_str().unwrap()), "{reason}");
        let measured = folders::measure(&program, &stop).unwrap();
        assert!(measured.blocked.unwrap().contains(repo.to_str().unwrap()));
    }
}

#[test]
fn pnpm_metadata_protects_files_outside_the_registry_layout() {
    for name in [
        "v12/metadata/work/report.jsonl",
        "v12/metadata/https%3A+registry.example/my notes.jsonl",
        "v12/metadata/https%3A+registry.example/plum.jsonl_tmp_draft",
        "metadata/registry.npmjs.org/plum.json_tmp_42_notes",
        "metadata-not-mine/notes",
        "metadata-v1.3/registry/draft",
        "v11/metadata-full/registry/todo",
        "v12/metadata/https%3A+registry.example/@fruit/notes",
        "v12/metadata/private.jsonl",
        "v12/metadata-private/descriptor/metadata/https%3A+registry.example/.env",
        "v12/metadata-pnpr-records/https%3A+registry.example/plum/notes.json",
        "v45/metadata/new/file.jsonl",
    ] {
        let home = Sandbox::new();
        let program = fixture(&home, Tool::Pnpm);
        let stop = Cancel::new();
        let path = program.others[0].join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "keep").unwrap();
        let reason = folders::check_contents(&program, &stop).unwrap_err();
        assert!(reason.contains("metadata"), "{reason}");
        assert!(folders::measure(&program, &stop).unwrap().blocked.is_some());
    }
}

#[test]
fn pnpm_metadata_accepts_registry_mirrors_and_keeps_other_cache_layouts_out_of_scope() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Pnpm);
    let stop = Cancel::new();
    for name in [
        "metadata/registry.npmjs.org/plum.json",
        "metadata-full/registry.npmjs.org/@fruit/plum.json",
        "metadata-v1.1/registry.npmjs.org/plum.json",
        "metadata-v1.2/registry.npmjs.org/plum.json",
        "metadata-v1.3/registry.npmjs.org/plum.json_tmp_42",
        "v12/metadata/https%3A+registry.example/plum.jsonl_tmp_42_0",
        "v12/metadata/https%3A+registry.example/plum_tmp_a.jsonl",
        "metadata-v1.3/registry/plum.json",
        "metadata-full-v1.3/registry/@fruit/plum.json",
        "metadata-ff-v1.3/registry/plum.json",
        "v11/metadata-full/registry/plum.jsonl",
        "v12/metadata/https%3A+registry.npmjs.org/is-number.jsonl",
        "v12/metadata/https%3A+registry.npmjs.org/@types/ms.jsonl",
        "v12/metadata-full-filtered/https%3A+registry.example/plum.jsonl",
        "v12/metadata-full/http%3A+localhost+9001%2Fteam/plum.jsonl",
        "v12/metadata/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/plum.jsonl",
        "v12/metadata-pnpr/https%3A+registry.example/plum.jsonl",
        "v12/metadata-private/descriptor/metadata/https%3A+registry.example/plum.jsonl",
        "v12/metadata-pnpr-records/https%3A+registry.example/@fruit/plum/1.0.0+r42.gated.json",
        "v12/metadata-pnpr-records/https%3A+registry.example/plum/1.0.0+r1.json",
        "v12/metadata/https%3A+registry.example/plum.jsonl.42.7.tmp",
        "v12/other/metadata/notes",
        "version/metadata/notes",
    ] {
        let path = program.others[0].join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "example").unwrap();
    }
    folders::check_contents(&program, &stop).unwrap();
    assert!(folders::measure(&program, &stop).unwrap().blocked.is_none());
}

#[test]
fn bare_repos_block_pnpm_during_measurement_and_after_review() {
    for store in ["pnpm/store", "pnpm/package-manager-store"] {
        for name in ["tmp/mirror.git", "links/@/plum/1/hash", "crates/sample"] {
            let home = Sandbox::new();
            let program = fixture(&home, Tool::Pnpm);
            fs::create_dir_all(&program.others[1]).unwrap();
            let stop = Cancel::new();
            let reviewed = folders::measure(&program, &stop).unwrap();
            let repo = PathBuf::from(home.path(store)).join("v11").join(name);
            fs::create_dir_all(repo.join("objects")).unwrap();
            fs::create_dir_all(repo.join("refs")).unwrap();
            fs::write(repo.join("HEAD"), "ref: refs/heads/main").unwrap();
            assert!(folders::ready(&program, &reviewed.stamp, &stop));
            let reason = folders::check_contents(&program, &stop).unwrap_err();
            assert!(reason.contains(repo.to_str().unwrap()), "{reason}");
            assert_eq!(
                folders::measure(&program, &stop).unwrap().blocked,
                Some(reason)
            );
        }
    }
}

#[test]
fn pnpm_store_buckets_only_allow_package_files() {
    for store in ["pnpm/store", "pnpm/package-manager-store"] {
        let home = Sandbox::new();
        let program = fixture(&home, Tool::Pnpm);
        let stop = Cancel::new();
        let folder = PathBuf::from(home.path(store)).join("v11/files/aa");
        fs::create_dir_all(&folder).unwrap();
        for suffix in ["", "-exec"] {
            fs::write(folder.join(format!("{}{suffix}", "cd".repeat(63))), "file").unwrap();
        }
        let reviewed = folders::measure(&program, &stop).unwrap();
        assert_eq!(reviewed.blocked, None);
        folders::check_contents(&program, &stop).unwrap();
        fs::write(folder.join("draft.md"), "work").unwrap();
        assert!(folders::ready(&program, &reviewed.stamp, &stop));
        let reason = folders::check_contents(&program, &stop).unwrap_err();
        assert!(reason.contains(folder.to_str().unwrap()), "{reason}");
        assert_eq!(
            folders::measure(&program, &stop).unwrap().blocked,
            Some(reason)
        );
    }
}

#[tokio::test]
async fn changing_either_store_after_inspection_stops_dispatch() {
    for store in ["pnpm/store", "pnpm/package-manager-store"] {
        let home = Sandbox::new();
        let program = fixture(&home, Tool::Pnpm);
        let bucket = PathBuf::from(home.path(store)).join("v11/files/ab");
        fs::create_dir_all(&bucket).unwrap();
        let stop = Cancel::new();
        let reviewed = folders::measure(&program, &stop).unwrap();
        fs::File::open(&bucket)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH)
            .unwrap();
        let checked = folders::check_contents(&program, &stop).unwrap();
        fs::write(bucket.join("draft.md"), "keep").unwrap();
        let outcome = run_if_ready(
            program,
            checked,
            &reviewed.stamp,
            &stop,
            "/usr/bin/sleep 10",
            || None,
        )
        .await;
        assert!(
            matches!(&outcome, Outcome::Skipped { message, .. } if message == CHANGED),
            "{outcome:?}"
        );
    }
}

#[test]
fn pnpm_tmp_subfolders_must_not_contain_personal_files() {
    for store in ["pnpm/store", "pnpm/package-manager-store"] {
        let home = Sandbox::new();
        let program = fixture(&home, Tool::Pnpm);
        let work = PathBuf::from(home.path(store)).join("v11/tmp/work");
        fs::create_dir_all(&work).unwrap();
        let stop = Cancel::new();
        assert!(folders::measure(&program, &stop).unwrap().blocked.is_none());
        fs::write(work.join("draft.md"), "keep").unwrap();
        assert!(folders::measure(&program, &stop).unwrap().blocked.is_some());
        assert!(folders::check_contents(&program, &stop).is_err());
    }
}

#[test]
fn pnpm_prune_pins_the_reviewed_package_manager_store() {
    let home = Sandbox::new();
    let mut program = fixture(&home, Tool::Pnpm);
    let configured = PathBuf::from(home.path("alt/custom"));
    program.others[1] = home.path("alt/package-manager-store").into();
    program.global_dir = Some(configured.clone());
    let command = program.cleanup();
    let global = command
        .as_std()
        .get_envs()
        .find_map(|(key, value)| (key == "PNPM_CONFIG_GLOBAL_DIR").then_some(value).flatten())
        .unwrap();
    assert_eq!(std::path::Path::new(global), configured);
    assert_eq!(
        std::path::Path::new(global).with_file_name("package-manager-store"),
        program.others[1]
    );
}

#[test]
fn only_empty_private_install_markers_can_remain_in_pnpm_tmp() {
    let home = Sandbox::new();
    let program = fixture(&home, Tool::Pnpm);
    let stop = Cancel::new();
    for root in [&program.root, &program.others[1].join("v11")] {
        let tmp = root.join("tmp");
        let install = tmp.join("private/pnpm-12.30.1-123-1");
        fs::create_dir_all(tmp.join("patch-commit")).unwrap();
        fs::create_dir_all(&install).unwrap();
        fs::write(install.join("in-use"), "").unwrap();
    }
    assert!(folders::measure(&program, &stop).unwrap().blocked.is_none());
    folders::check_contents(&program, &stop).unwrap();
    fs::write(
        program.root.join("tmp/private/pnpm-12.30.1-123-1/in-use"),
        "work",
    )
    .unwrap();
    assert!(folders::check_contents(&program, &stop).is_err());
}
