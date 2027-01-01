#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use support::World;

async fn pairing_payload(world: &World, options: &[&str]) -> Value {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let invite = URL_SAFE_NO_PAD.encode(
        json!({
            "agentUrl": format!("ws://{}", listener.local_addr().unwrap()),
            "code": "fixture",
            "certificateFingerprint": null,
        })
        .to_string(),
    );
    let mut pairing = world
        .command(&["agent", "pair", &format!("ffp1_{invite}")])
        .args(options)
        .spawn()
        .unwrap();
    let request = async {
        let (stream, _) = listener.accept().await.unwrap();
        let mut reader = BufReader::new(stream);
        let mut length = None;
        loop {
            let mut line = String::new();
            assert_ne!(reader.read_line(&mut line).await.unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            if let Some(value) = line.strip_prefix("Content-Length: ") {
                length = Some(value.trim().parse::<usize>().unwrap());
            }
        }
        let mut body = vec![0; length.unwrap()];
        reader.read_exact(&mut body).await.unwrap();
        serde_json::from_slice::<Value>(&body).unwrap()
    };
    let request = tokio::time::timeout(Duration::from_secs(20), request)
        .await
        .unwrap();
    assert!(!pairing.wait().await.unwrap().success());
    assert_eq!(request["tag"], "Pair");
    request["payload"].clone()
}

#[tokio::test]
async fn pairing_and_connecting_skip_git_and_github_when_repos_are_off() {
    let mut world = World::new().await;
    world.program(
        "git",
        "#!/bin/sh\necho git >> \"$HOME/probes\"\necho 'git version 2.42.0'\n",
    );
    world.program(
        "gh",
        "#!/bin/sh\necho gh >> \"$HOME/probes\"\necho reedfrog\n",
    );
    world.write("Projects/notes", "", 0);
    let enabled = pairing_payload(&world, &[]).await;
    assert_eq!(enabled["suggestedRoots"], json!(["~/Projects"]));
    assert_eq!(enabled["info"]["githubCli"]["login"], "reedfrog");
    assert_eq!(enabled["info"]["system"]["versions"]["git"], "2.42.0");
    let log = world.path("probes");
    let probes = || std::fs::read_to_string(&log).unwrap();
    let before = probes();

    world.write(
        "config/policy.json",
        r#"{"allowedTiers":[],"deniedTiers":["repositories","sessions"]}"#,
        0,
    );
    let disabled = pairing_payload(&world, &[]).await;
    assert_eq!(disabled["suggestedRoots"], json!([]));
    world.start();
    world
        .until("the hub receives the machine details", |state| {
            state.requests.iter().any(|tag| tag == "Heartbeat")
        })
        .await;
    let connect = world
        .state()
        .received
        .iter()
        .map(|text| serde_json::from_str::<Value>(text).unwrap())
        .find(|message| message["tag"] == "Connect")
        .unwrap();
    for info in [&disabled["info"], &connect["payload"]["info"]] {
        assert_eq!(info["githubCli"]["_tag"], "Unavailable");
        assert_eq!(info["system"]["versions"]["git"], Value::Null);
    }
    assert_eq!(probes(), before);
}

#[tokio::test]
async fn pairing_with_explicit_permission_suggests_roots_without_changing_the_old_policy() {
    let world = World::new().await;
    world.write("Projects/notes", "", 0);
    let denied = r#"{"allowedTiers":[],"deniedTiers":["repositories"]}"#;
    world.write("config/policy.json", denied, 0);
    let request = pairing_payload(&world, &["--allow", "repositories"]).await;
    assert_eq!(request["suggestedRoots"], json!(["~/Projects"]));
    assert_eq!(
        std::fs::read_to_string(world.path("config/policy.json")).unwrap(),
        denied
    );
}

#[tokio::test]
async fn pairing_with_repos_off_then_allowing_them_reads_github_without_restarting() {
    let mut world = World::new().await;
    world.repository(
        "Projects/orchard",
        Some("https://github.com/example/orchard.git"),
    );
    world.write(
        "config/policy.json",
        r#"{"allowedTiers":[],"deniedTiers":["repositories"]}"#,
        0,
    );
    world.program(
        "gh",
        r#"#!/bin/sh
echo "$1 $2" >> "$HOME/github"
while [ ! -f "$HOME/resume" ]; do sleep 0.1; done
echo reedfrog
"#,
    );
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world
        .until("the hub sees no folders", |state| {
            discoveries(state).last() == Some(&(0, 0))
        })
        .await;
    assert!(!world.path("github").exists());
    assert!(
        world
            .command(&["agent", "allow", "repositories"])
            .status()
            .await
            .unwrap()
            .success()
    );
    world
        .until("the hub sees the checkout", |state| {
            discoveries(state).last() == Some(&(1, 1))
        })
        .await;
    world.write("resume", "", 0);
    world
        .until("GitHub checks start", |_| {
            std::fs::read_to_string(world.path("github"))
                .is_ok_and(|calls| calls.contains("api graphql"))
        })
        .await;
    assert_eq!(world.state().connections, 1);
}

#[tokio::test]
async fn pairing_discards_repo_details_if_access_changes_during_the_github_check() {
    let world = World::new().await;
    world.write("Projects/notes", "", 0);
    world.program("git", "#!/bin/sh\necho 'git version 2.42.0'\n");
    world.program(
        "gh",
        r#"#!/bin/sh
echo '{"allowedTiers":[],"deniedTiers":["repositories"]}' > "$FLEETFROG_CONFIG_DIR/policy.json"
echo reedfrog
"#,
    );

    let request = pairing_payload(&world, &[]).await;
    assert!(world.path("config/policy.json").exists());
    assert_eq!(request["suggestedRoots"], json!([]));
    assert_eq!(request["info"]["githubCli"]["_tag"], "Unavailable");
    assert_eq!(request["info"]["system"]["versions"]["git"], Value::Null);
}

#[tokio::test]
async fn pairing_again_applies_new_permissions_only_to_the_new_hub() {
    let mut first = World::new().await;
    let second = World::new().await;
    first.start();
    first
        .until("the first hub connects", |state| {
            state.requests.iter().any(|tag| tag == "Heartbeat")
        })
        .await;
    let next = first.path("config/next.json");
    std::fs::copy(second.path("config/agent.json"), &next).unwrap();
    std::fs::rename(next, first.path("config/agent.json")).unwrap();
    assert!(
        first
            .command(&["agent", "allow", "management"])
            .status()
            .await
            .unwrap()
            .success()
    );
    let granted = |state: &support::State| {
        state
            .received
            .iter()
            .any(|message| message.contains("\"management\""))
    };
    tokio::select! {
        () = first.until("the old hub sees management", granted) => panic!("the old hub received management"),
        () = second.until("the new hub sees management", granted) => {}
    }
    let path = first.path("config/agent.json");
    let mut pairing: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    pairing["token"] = json!("new-fixture-token");
    let next = first.path("config/next.json");
    std::fs::write(&next, pairing.to_string()).unwrap();
    std::fs::rename(next, path).unwrap();
    second
        .until("pairing to the same hub reconnects", |state| {
            state.connections >= 2
                && state
                    .requests
                    .iter()
                    .filter(|tag| *tag == "Connect")
                    .count()
                    >= 2
        })
        .await;
    first.stop_as_a_service_does().await;
    assert!(!granted(&first.state()));
}

#[tokio::test]
async fn pairing_again_warns_before_the_new_hub_can_manage_permissions() {
    let world = World::new().await;
    assert!(
        world
            .command(&["agent", "allow", "management"])
            .status()
            .await
            .unwrap()
            .success()
    );
    let payload = URL_SAFE_NO_PAD.encode(
        r#"{"agentUrl":"ws://another.example.invalid","code":"test","certificateFingerprint":null}"#,
    );
    let invite = format!("ffp1_{payload}");
    for options in [&[][..], &["--json"][..]] {
        let result = world
            .command(&["agent", "pair", &invite])
            .args(options)
            .output()
            .await
            .unwrap();
        assert!(!result.status.success());
        assert!(result.stdout.is_empty());
        let stderr = String::from_utf8(result.stderr).unwrap();
        let (notice, _) = stderr.split_once("does not use TLS").unwrap();
        assert!(notice.contains("Dashboard management stays on"), "{stderr}");
        assert!(
            notice.contains("fleetfrog agent deny management"),
            "{stderr}"
        );
    }
}

#[tokio::test]
async fn a_refused_pairing_creates_no_settings() {
    let world = World::new().await;
    let payload = URL_SAFE_NO_PAD.encode(
        r#"{"agentUrl":"ws://another.example.invalid","code":"test","certificateFingerprint":null}"#,
    );
    let result = world
        .command(&["agent", "pair", &format!("ffp1_{payload}")])
        .env("FLEETFROG_CONFIG_DIR", world.path("unused"))
        .output()
        .await
        .unwrap();

    let stderr = String::from_utf8(result.stderr).unwrap();
    assert!(stderr.contains("does not use TLS"), "{stderr}");
    assert!(!world.path("unused").exists());
}

#[tokio::test]
async fn a_busy_policy_lock_does_not_withdraw_management_after_a_refused_change() {
    let mut world = World::new().await;
    assert!(
        world
            .command(&["agent", "allow", "management"])
            .status()
            .await
            .unwrap()
            .success()
    );
    world.start();
    world
        .until("the agent connects", |state| {
            state.requests.iter().any(|r| r == "Heartbeat")
        })
        .await;
    let lock = std::fs::OpenOptions::new()
        .write(true)
        .open(world.path("config/policy.lock"))
        .unwrap();
    lock.lock().unwrap();
    world.send(json!({
        "_tag":"AgentSettings",
        "requestId":"stale",
        "actor":"Admin",
        "revision":"stale",
        "operation":{"_tag":"Exclude","path":"/work"}
    }));
    world
        .until("the stale change is refused", |state| {
            state.requests.iter().any(|r| r == "ReportAgentSettings")
        })
        .await;
    drop(lock);
    assert!(
        world
            .state()
            .advertised
            .iter()
            .all(|caps| caps["settings"].is_object())
    );
    world.stop().await;
}

#[tokio::test]
async fn keeps_reporting_its_scans_while_nothing_changes() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    world
        .until("two scans report no changes", |state| {
            state
                .reports
                .iter()
                .filter(|report| {
                    report["_tag"] == "Status"
                        && report["changed"] == json!([])
                        && report["removedPaths"] == json!([])
                })
                .count()
                >= 2
        })
        .await;

    world.stop().await;
}

fn make_named_pipe(path: &Path) {
    let made = Command::new("mkfifo").arg(path).status().unwrap();

    assert!(made.success());
}

#[tokio::test]
async fn a_repository_that_never_answers_leaves_the_others_reported() {
    let mut world = World::new().await;
    let orchard = world.text_path("Projects/orchard");
    world.repository("Projects/orchard", None);
    world.repository("Archive/meadow", None);
    make_named_pipe(&world.path("Archive/meadow/.git/fleetfrog-archive.json"));
    world.state().configuration["archiveFolder"] = json!(world.path("Archive"));
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    world
        .until("the healthy repository is reported", |state| {
            latest_status(state, &orchard).is_some_and(|status| status["untracked"]["total"] == 0)
        })
        .await;
    world.write("Projects/orchard/apples.txt", "apples", 0);
    world
        .until("its new file is reported", |state| {
            latest_status(state, &orchard).is_some_and(|status| status["untracked"]["total"] == 1)
        })
        .await;

    assert!(
        world
            .state()
            .reports
            .iter()
            .all(|report| report["_tag"] == "Status" && report["removedPaths"] == json!([]))
    );

    world.stop().await;
}

#[tokio::test]
async fn reports_live_usage_only_while_the_hub_asks_for_it() {
    let live = |state: &support::State| {
        state
            .requests
            .iter()
            .filter(|request| *request == "ReportLiveUsage")
            .count()
    };
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    world
        .until("the agent has scanned", |state| state.reports.len() >= 3)
        .await;
    assert_eq!(live(&world.state()), 0);

    world.state().configuration["schedule"]["liveUsageSeconds"] = json!(1);
    world.configure();
    world
        .until("two live readings arrive", |state| live(state) >= 2)
        .await;

    world.state().configuration["schedule"]
        .as_object_mut()
        .unwrap()
        .remove("liveUsageSeconds");
    world.configure();

    let scans = world.state().reports.len();
    world
        .until("the agent has stopped", |state| {
            state.reports.len() >= scans + 2
        })
        .await;

    let reported = live(&world.state());
    let scans = world.state().reports.len();
    world
        .until("the agent has had time for more", |state| {
            state.reports.len() >= scans + 3
        })
        .await;
    assert_eq!(live(&world.state()), reported);

    world.stop().await;
}

fn latest_checkout<'a>(state: &'a support::State, path: &str) -> Option<&'a Value> {
    state
        .reports
        .iter()
        .rev()
        .filter_map(|report| report.get("changed").or_else(|| report.get("checkouts")))
        .filter_map(Value::as_array)
        .flatten()
        .find(|checkout| checkout["path"] == path)
}

fn latest_status<'a>(state: &'a support::State, path: &str) -> Option<&'a Value> {
    latest_checkout(state, path).map(|checkout| &checkout["status"]["git"])
}

fn latest_main_path<'a>(state: &'a support::State, path: &str) -> Option<&'a str> {
    latest_checkout(state, path)?["worktree"]["mainPath"].as_str()
}

fn names(list: &Value) -> Vec<&str> {
    list["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap())
        .collect()
}

fn log_git(world: &World, costly_folder: &str) {
    let log = world.text_path("git.log");
    let costly = world.text_path("costly");

    world.program(
        "git",
        &format!(
            r#"#!/bin/sh
[ "$1" = -C ] && cd "$2"
echo "$(basename "$(pwd)") $*" >> "{log}"
case "$(pwd) $*" in *{costly_folder}*status*)
  i=0; while [ -e "{costly}" ] && [ $i -lt 300000 ]; do i=$((i + 1)); done
  [ -e "{costly}" ] && echo "$(basename "$(pwd)") costly" >> "{log}" ;;
esac
PATH="${{PATH#*:}}" exec git "$@"
"#
        ),
    );
}

fn count_git(world: &World, folder: &str, command: &str) -> usize {
    std::fs::read_to_string(world.path("git.log"))
        .unwrap()
        .lines()
        .filter(|line| line.starts_with(&format!("{folder} ")) && line.contains(command))
        .count()
}

#[tokio::test]
async fn discovery_follows_a_symlink_to_git_outside_the_scanned_folders() {
    let mut world = World::new().await;
    world.repository("original", None);
    std::fs::create_dir_all(world.path("Projects/link")).unwrap();
    std::os::unix::fs::symlink(
        world.path("original/.git"),
        world.path("Projects/link/.git"),
    )
    .unwrap();
    world.start();
    world
        .until("the first scan arrives", |state| !state.reports.is_empty())
        .await;
    assert!(latest_status(&world.state(), &world.text_path("original")).is_some());
    world.stop().await;
}

#[tokio::test]
async fn discovery_skips_redundant_queries_and_recounts_after_a_fetch() {
    let mut world = World::new().await;
    let repo = "Projects/orchard";
    let path = world.text_path(repo);
    world.repository("source", None);
    world.git("source", &["commit", "--allow-empty", "-m", "second"]);
    let source = format!("file://{}", world.text_path("source"));
    world.git("Projects", &["clone", "--depth=1", &source, "orchard"]);
    let forget = ["update-ref", "-d", "refs/remotes/origin/main"];
    world.git(repo, &forget);
    log_git(&world, "orchard");
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    let local = |state: &support::State| {
        latest_status(state, &path)
            .and_then(|git| git["branches"]["items"][0]["tip"]["localCommits"].as_u64())
    };
    world
        .until("the shallow tip is local", |state| local(state) == Some(1))
        .await;
    assert_eq!(count_git(&world, "orchard", " worktree list "), 0);
    let counts = || count_git(&world, "orchard", " rev-list --count ");
    let initial = counts();

    world.git(repo, &["fetch", "--unshallow", "origin"]);
    world
        .until("the remote has the tip", |state| local(state) == Some(0))
        .await;
    assert_eq!(counts(), initial);

    world.git(repo, &forget);
    world
        .until("both commits are local", |state| local(state) == Some(2))
        .await;
    world.stop().await;
}

#[tokio::test]
async fn keeps_checking_a_repository_in_use_while_quiet_ones_cost_too_much() {
    let mut world = World::new().await;
    log_git(&world, "quiet");
    world.repository("Projects/orchard", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    let orchard = world.text_path("Projects/orchard");
    let untracked = |state: &support::State, file: &str| {
        latest_status(state, &orchard)
            .is_some_and(|git| git["untracked"].to_string().contains(file))
    };

    world
        .until("the first scan arrives", |state| {
            latest_status(state, &orchard).is_some()
        })
        .await;
    world.write("Projects/orchard/first.txt", "1", 0);
    world
        .until("the first file arrives", |state| {
            untracked(state, "first.txt")
        })
        .await;

    world.write("costly", "", 0);
    world
        .until("a costly check of the quiet one ends", |_| {
            count_git(&world, "quiet", "costly") > 0
        })
        .await;

    let costly = count_git(&world, "quiet", " status ");

    for file in ["second.txt", "third.txt"] {
        world.write(&format!("Projects/orchard/{file}"), "1", 0);
        world
            .until("the next file arrives", |state| untracked(state, file))
            .await;
    }

    assert_eq!(count_git(&world, "quiet", " status "), costly);
    world.stop().await;
}

#[tokio::test]
async fn keeps_checking_quiet_repositories_while_one_in_use_costs_too_much() {
    let mut world = World::new().await;
    log_git(&world, "ripe");
    world.repository("Projects/ripe", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    let ripe = world.text_path("Projects/ripe");

    world
        .until("the first scan arrives", |state| {
            latest_status(state, &ripe).is_some()
        })
        .await;
    world.write("Projects/ripe/first.txt", "1", 0);
    world
        .until("the first file arrives", |state| {
            latest_status(state, &ripe).is_some_and(|git| git["untracked"]["total"] == 1)
        })
        .await;

    world.write("costly", "", 0);
    world.write("Projects/ripe/second.txt", "1", 0);
    world
        .until("a costly check arrives", |state| {
            latest_status(state, &ripe).is_some_and(|git| git["untracked"]["total"] == 2)
        })
        .await;

    let [costly, quiet] = ["ripe", "quiet"].map(|folder| count_git(&world, folder, " status "));

    world
        .until("the quiet one is checked three more times", |_| {
            count_git(&world, "quiet", " status ") >= quiet + 3
        })
        .await;

    assert_eq!(count_git(&world, "ripe", " status "), costly);
    world.stop().await;
}

#[tokio::test]
async fn finds_a_new_clone_sooner_than_it_checks_git() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(120);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    world
        .until("the first scan arrives", |state| !state.reports.is_empty())
        .await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    world.repository("Projects/mango", None);

    let mango = world.text_path("Projects/mango");

    world
        .until("the new clone arrives", |state| {
            latest_status(state, &mango).is_some()
        })
        .await;
    world.stop().await;
}

fn hold_git(world: &World, in_orchard: &str) -> [PathBuf; 3] {
    let [hold, waiting, release] = ["hold", "waiting", "release"].map(|name| world.path(name));

    world.program(
        "git",
        &format!(
            r#"#!/bin/sh
[ "$1" = -C ] && cd "$2"
case "$(pwd) $*" in
  *orchard*" status "*) {in_orchard} ;;
  *quiet*" status "*)
    if [ -e "{}" ]; then
      touch "{}"
      while [ -e "{}" ] && [ ! -e "{}" ]; do sleep 0.05; done
    fi ;;
esac
PATH="${{PATH#*:}}" exec git "$@"
"#,
            hold.display(),
            waiting.display(),
            hold.display(),
            release.display()
        ),
    );

    [hold, waiting, release]
}

#[tokio::test]
async fn keeps_checking_a_repository_in_use_while_a_quiet_one_is_slow_to_read() {
    let mut world = World::new().await;
    let [hold, waiting, release] = hold_git(&world, r#"touch "scan-$(ls | wc -l).txt""#);

    world.repository("Projects/orchard", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    let orchard = world.text_path("Projects/orchard");

    world
        .until("the repository in use has changed", |state| {
            state.reports.len() >= 4
        })
        .await;
    std::fs::write(&hold, "").unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        while !waiting.exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the quiet repository is read again");

    let scans = std::fs::read_dir(&orchard)
        .unwrap()
        .filter(|entry| {
            let name = entry.as_ref().unwrap().file_name();

            name.to_string_lossy().starts_with("scan-")
        })
        .count() as u64;
    let mango = world.text_path("Projects/mango");

    world.repository("Projects/mango", None);

    world
        .until("two more changes and a new clone arrive", |state| {
            latest_status(state, &orchard)
                .and_then(|git| git["untracked"]["total"].as_u64())
                .is_some_and(|total| total >= scans + 2)
                && latest_status(state, &mango).is_some()
        })
        .await;
    std::fs::write(&release, "").unwrap();
    world.stop().await;
}

#[tokio::test]
async fn follows_a_repository_that_has_been_quiet_and_checkouts_that_arrive() {
    let mut world = World::new().await;
    log_git(&world, "orchard");
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    let orchard = world.text_path("Projects/orchard");
    let mango = world.text_path("Projects/fruit/mango");
    let counts = || ["status", "for-each-ref"].map(|command| count_git(&world, "orchard", command));

    world
        .until("the first scan arrives", |state| !state.reports.is_empty())
        .await;
    world.repository("Projects/fruit/mango", None);
    world
        .until("the repository has been quiet for a while", |state| {
            state.reports.len() >= 7
        })
        .await;

    let [status, refs] = counts();

    world
        .until("the repository is checked twice more", |state| {
            state.reports.len() >= 9
        })
        .await;

    let [status_later, refs_later] = counts();

    assert!(status_later > status);
    assert_eq!(refs_later, refs);
    assert!(latest_status(&world.state(), &mango).is_none());
    world.git("Projects/orchard", &["branch", "harvest"]);
    world
        .until("the new branch arrives", |state| {
            latest_status(state, &orchard)
                .is_some_and(|git| names(&git["branches"]) == ["harvest", "main"])
        })
        .await;

    let tree = world.text_path("trees/harvest");

    world.git(
        "Projects/orchard",
        &["worktree", "add", "-q", &tree, "harvest"],
    );
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.configure();
    world
        .until("the worktree and the new repository arrive", |state| {
            latest_status(state, &tree).is_some_and(|git| git["head"]["name"] == "harvest")
                && latest_status(state, &mango).is_some()
                && latest_status(state, &orchard)
                    .is_some_and(|git| git["worktrees"][0]["path"] == tree.as_str())
        })
        .await;

    world.stop().await;
}

#[tokio::test]
async fn rereads_stashes_and_a_detached_commit_only_after_they_change() {
    let mut world = World::new().await;
    log_git(&world, "orchard");
    world.repository("Projects/orchard", None);

    for name in ["older", "newer"] {
        world.write("Projects/orchard/notes.txt", name, 0);
        world.git("Projects/orchard", &["stash", "push", "-u", "-m", name]);
    }

    world.git("Projects/orchard", &["switch", "--detach"]);
    world.git(
        "Projects/orchard",
        &["commit", "--allow-empty", "-m", "detached"],
    );
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();

    let orchard = world.text_path("Projects/orchard");
    let unpushed = |state: &support::State| {
        latest_status(state, &orchard).map(|git| git["head"]["unpushedCommits"].clone())
    };
    let counts = || {
        ["status", "stash list", "rev-list", "log -1"]
            .map(|command| count_git(&world, "orchard", command))
    };

    world
        .until("the repository has been quiet for a while", |state| {
            state.reports.len() >= 7
        })
        .await;
    assert_eq!(unpushed(&world.state()), Some(json!(1)));

    let [status, reads @ ..] = counts();

    world
        .until("the repository is checked twice more", |state| {
            state.reports.len() >= 9
        })
        .await;

    let [status_later, reads_later @ ..] = counts();

    assert!(status_later > status);
    assert_eq!(reads_later, reads);

    world.git("Projects/orchard", &["stash", "drop", "stash@{1}"]);
    world
        .until("only the newer stash is left", |state| {
            latest_status(state, &orchard).is_some_and(|git| {
                git["stashes"]["total"] == 1
                    && git["stashes"]["items"][0]["message"] == "On main: newer"
            })
        })
        .await;

    world.git(
        "Projects/orchard",
        &["update-ref", "refs/remotes/origin/main", "HEAD"],
    );
    world
        .until("the detached commit is on a remote", |state| {
            unpushed(state) == Some(json!(0))
        })
        .await;

    world.stop().await;
}

#[tokio::test]
async fn keeps_new_worktrees_with_a_main_checkout_whose_git_directory_moved() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);

    let orchard = world.text_path("Projects/orchard");
    let [spring, autumn] =
        ["spring", "autumn"].map(|name| world.text_path(&format!("trees/{name}")));

    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();
    world
        .until("the first scan arrives", |state| {
            latest_status(state, &orchard).is_some()
        })
        .await;
    world.git(
        "Projects/orchard",
        &[
            "init",
            "-q",
            "--separate-git-dir",
            &world.text_path("orchard.git"),
        ],
    );
    world.git("Projects/orchard", &["worktree", "add", "-q", &spring]);
    world
        .until("the first worktree arrives", |state| {
            latest_main_path(state, &spring).is_some()
        })
        .await;
    world.git("Projects/orchard", &["worktree", "add", "-q", &autumn]);
    world
        .until("the new worktree arrives", |state| {
            latest_main_path(state, &autumn).is_some()
        })
        .await;

    for tree in [&spring, &autumn] {
        assert_eq!(latest_main_path(&world.state(), tree), Some(&*orchard));
    }

    world.stop().await;
}

#[tokio::test]
async fn follows_a_worktree_whose_main_checkout_left_the_scanned_folders() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);

    let tree = world.text_path("Projects/harvest");
    let moved = world.text_path("elsewhere/orchard");

    world.git("Projects/orchard", &["worktree", "add", "-q", &tree]);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();
    world
        .until("the first scan arrives", |state| {
            latest_main_path(state, &tree).is_some()
        })
        .await;
    std::fs::create_dir_all(world.path("elsewhere")).unwrap();
    std::fs::rename(world.path("Projects/orchard"), &moved).unwrap();
    world.git("elsewhere/orchard", &["worktree", "repair", &tree]);
    world
        .until("the worktree is read from the new place", |state| {
            latest_main_path(state, &tree) == Some(&*moved)
                && latest_status(state, &tree).is_some_and(|git| git["head"]["name"] == "harvest")
        })
        .await;
    world.stop().await;
}

#[tokio::test]
async fn corrects_a_report_that_was_abandoned_before_the_hub_confirmed_it() {
    let mut world = World::new().await;
    let [hold, waiting, release] = hold_git(&world, ":");
    world.repository("Projects/orchard", None);
    world.repository("Projects/quiet", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
    world.start();

    let orchard = world.text_path("Projects/orchard");
    let untracked = |state: &support::State, total: u64| {
        latest_status(state, &orchard).is_some_and(|git| git["untracked"]["total"] == total)
    };

    world
        .until("the first scan arrives", |state| untracked(state, 0))
        .await;
    world.write("Projects/orchard/first.txt", "1", 0);
    world
        .until("the first file arrives", |state| untracked(state, 1))
        .await;

    std::fs::write(&hold, "").unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        while !waiting.exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the quiet repository is read again");
    world.state().unanswered_report = Some("second.txt".into());
    world.write("Projects/orchard/second.txt", "1", 0);
    world
        .until("the second file arrives", |state| untracked(state, 2))
        .await;

    std::fs::remove_file(world.path("Projects/orchard/second.txt")).unwrap();
    std::fs::write(&release, "").unwrap();
    world
        .until("the hub hears that the second file went", |state| {
            untracked(state, 1)
        })
        .await;
    world.stop().await;
}

#[tokio::test]
async fn says_when_a_repository_is_damaged() {
    let mut world = World::new().await;
    let damage: [(&str, &[&str]); 4] = [
        ("emptied-head", &["HEAD"]),
        ("emptied-branch", &["refs/heads/main"]),
        ("no-objects", &[]),
        ("no-origin", &["HEAD"]),
    ];

    for (name, emptied) in damage {
        let folder = format!("Projects/{name}");
        let origin = format!("https://example.test/{name}.git");

        world.repository(&folder, (name != "no-origin").then_some(origin.as_str()));

        if name != "no-origin" {
            let linked = format!("../{name}-linked");

            world.git(&folder, &["worktree", "add", "-q", &linked]);
        }

        for file in emptied {
            world.write(&format!("{folder}/.git/{file}"), "", 0);
        }
    }

    std::fs::remove_dir_all(world.path("Projects/no-objects/.git/objects")).unwrap();
    std::fs::create_dir_all(world.path("Projects/not-a-repository/.git")).unwrap();
    world.start();
    world
        .until("the first scan arrives", |state| !state.reports.is_empty())
        .await;

    let failure = |name: &str| {
        let path = world.text_path(&format!("Projects/{name}"));

        latest_checkout(&world.state(), &path)
            .and_then(|checkout| checkout["status"]["message"].as_str().map(String::from))
    };

    for (name, part) in [
        ("emptied-head", "emptied-head/.git/HEAD"),
        ("emptied-head-linked", "emptied-head/.git/HEAD"),
        ("no-objects", "no-objects/.git/objects"),
        ("no-objects-linked", "no-objects/.git/objects"),
    ] {
        let part = world.text_path(&format!("Projects/{part}"));

        assert_eq!(
            failure(name),
            Some(format!(
                "The repository is damaged. {part} is missing or can't be read."
            ))
        );
    }

    assert_eq!(
        failure("emptied-branch").as_deref(),
        Some("The repository is damaged. Its current branch can't be read.")
    );
    assert_eq!(
        world.state().reports[0]["checkouts"]
            .as_array()
            .unwrap()
            .len(),
        6
    );

    world.stop().await;
}

#[tokio::test]
async fn reports_a_previously_read_archive_that_stops_answering_after_restart() {
    let mut world = World::new().await;
    let archived = world.text_path("Archive/meadow");
    world.repository("Projects/orchard", None);
    world.repository("Archive/meadow", None);
    world.state().configuration["archiveFolder"] = json!(world.path("Archive"));
    world.start();
    world
        .until("both repositories are read", |state| {
            latest_status(state, &archived).is_some()
        })
        .await;
    world.stop().await;
    world.state().reports.clear();
    make_named_pipe(&world.path("Archive/meadow/.git/fleetfrog-archive.json"));
    world.start();
    world
        .until("the healthy copy is reported", |state| {
            latest_status(state, &world.text_path("Projects/orchard")).is_some()
        })
        .await;
    world.stop().await;
    let state = world.state();
    let report = state
        .reports
        .iter()
        .find(|report| report["_tag"] == "Status")
        .unwrap();
    assert_eq!(report["removedPaths"], json!([]));
    assert_eq!(report["unavailablePaths"], json!([archived]));
}

#[tokio::test]
async fn moving_a_checkout_off_a_connected_drive_removes_the_old_path() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    let path = world.text_path("Projects/orchard");
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world
        .until("the first reading", |state| {
            latest_status(state, &path).is_some()
        })
        .await;
    std::fs::rename(&path, world.path("elsewhere")).unwrap();
    world
        .until("the old checkout is removed", |state| {
            state.reports.iter().any(|report| {
                report["removedPaths"] == json!([path]) && report.get("unavailablePaths").is_none()
            })
        })
        .await;
    world.stop().await;
}

#[tokio::test]
async fn losing_access_to_a_symlinked_folder_does_not_remove_its_checkouts() {
    use std::os::unix::fs::{PermissionsExt, symlink};
    let mut world = World::new().await;
    world.repository("Projects/healthy", None);
    world.repository("Private/code/orchard", None);
    let path = world.text_path("Private/code/orchard");
    let parent = world.path("Private");
    symlink(world.path("Private/code"), world.path("Code")).unwrap();
    world.state().configuration["discoveryRoots"] =
        json!([world.path("Projects"), world.path("Code")]);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world
        .until("a first reading", |s| latest_status(s, &path).is_some())
        .await;
    let reports = world.state().reports.clone();
    assert!(reports.iter().any(|report| {
        report
            .get("roots")
            .or_else(|| report.get("discoveredRoots"))
            .and_then(Value::as_array)
            .is_some_and(|roots| {
                roots.iter().any(|root| {
                    root["path"] == world.text_path("Code")
                        && root["resolvedPath"] == world.text_path("Private/code")
                })
            })
    }));
    world.state().reports.clear();
    std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o000)).unwrap();
    world
        .until("the agent checks the folder", |s| {
            s.reports.iter().any(|r| {
                r["unavailablePaths"] == json!([path]) || r["removedPaths"] == json!([path])
            })
        })
        .await;
    world.stop().await;
    let first = world.state().reports.clone();
    world.state().reports.clear();
    world.start();
    world
        .until("the healthy checkout returns", |s| {
            latest_status(s, &world.text_path("Projects/healthy")).is_some()
        })
        .await;
    world.stop().await;
    std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o700)).unwrap();
    for reports in [first, world.state().reports.clone()] {
        let report = reports
            .iter()
            .find(|r| r["unavailablePaths"] == json!([path]) || r["removedPaths"] == json!([path]))
            .expect("agent reports the inaccessible checkout");
        assert_eq!(report["removedPaths"], json!([]));
        assert_eq!(report["unavailablePaths"], json!([path]));
    }
}

#[tokio::test]
async fn incomplete_git_reads_keep_the_last_work_without_hiding_healthy_worktrees() {
    use std::os::unix::fs::PermissionsExt;
    let mut world = World::new().await;
    for directory in ["Projects/shop", "Projects/orchard", "Projects/field"] {
        world.repository(directory, None);
    }
    world.repository("Projects/head", Some("https://example.test/demo/head.git"));
    world.repository("Projects/current", None);
    let current = world.text_path("Projects/current");
    world.repository("Projects/branch", None);
    world.git("Projects/branch", &["switch", "-c", "feature"]);
    world.git(
        "Projects/branch",
        &["commit", "--allow-empty", "-m", "unsent"],
    );
    world.git("Projects/branch", &["switch", "main"]);
    let head = world.text_path("Projects/head");
    let branch = world.text_path("Projects/branch");
    let linked = world.text_path("Private/harvest");
    world.git("Projects/field", &["worktree", "add", "-q", &linked]);
    world.write("Projects/shop/notes/draft", "fruit", 0);
    world.write("Projects/orchard/notes", "trees", 0);
    world.git("Projects/orchard", &["add", "notes"]);
    let shop = world.text_path("Projects/shop");
    let orchard = world.text_path("Projects/orchard");
    let field = world.text_path("Projects/field");
    world.start();
    world
        .until("all readings", |s| {
            [&shop, &orchard, &field, &linked, &branch, &head, &current]
                .iter()
                .all(|path| latest_status(s, path).is_some())
        })
        .await;
    world.stop().await;
    world.state().reports.clear();
    let blocked = [
        "Projects/current/.git/refs/heads/main",
        "Projects/head/.git/HEAD",
        "Projects/branch/.git/refs/heads/feature",
        "Projects/shop/notes",
        "Projects/orchard/.git/index",
        "Private",
    ]
    .map(|name| world.path(name));
    for path in &blocked {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).unwrap();
    }
    world.start();
    world
        .until("the scan finishes", |s| {
            s.reports
                .iter()
                .any(|r| r["_tag"] == "Status" || r["_tag"] == "Discovery")
        })
        .await;
    world.stop().await;
    for path in &blocked {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let state = world.state();
    let report = state
        .reports
        .iter()
        .find(|r| r["_tag"] == "Status" || r["_tag"] == "Discovery")
        .unwrap();
    assert_eq!(
        report["unavailablePaths"],
        json!([linked, branch, current, head, orchard, shop])
    );
    assert_eq!(report["removedPaths"], json!([]));
    assert!(latest_status(&state, &field).is_some_and(Value::is_object));
}

#[tokio::test]
async fn an_unreadable_unrelated_directory_does_not_interrupt_discovery_or_trash() {
    use std::os::unix::fs::PermissionsExt;
    let mut world = World::new().await;
    world.repository("Projects/healthy", None);
    let database = world.path("Projects/database");
    std::fs::create_dir(&database).unwrap();
    std::fs::set_permissions(&database, std::fs::Permissions::from_mode(0o000)).unwrap();
    world.start();
    world
        .until("the trash after discovery", |state| {
            state.reports.iter().any(|report| report["_tag"] == "Trash")
        })
        .await;
    world.stop().await;
    std::fs::set_permissions(database, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(world.state().reports[0]["_tag"], "Discovery");
}

#[tokio::test]
async fn a_checkout_returns_after_a_partial_status_rescan_without_the_dashboard() {
    use std::os::unix::fs::PermissionsExt;
    let mut world = World::new().await;
    world.repository("Projects/healthy", None);
    world.repository("Projects/private/shop", None);
    let folder = world.path("Projects/private");
    let path = world.text_path("Projects/private/shop");
    world.state().configuration["schedule"]["dashboardVisible"] = json!(false);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world
        .until("the first reading", |s| latest_status(s, &path).is_some())
        .await;
    world.state().reports.clear();
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o000)).unwrap();
    world
        .until("a partial rescan", |s| {
            s.reports
                .iter()
                .any(|r| r["discoveredRoots"].is_array() && r["unavailablePaths"] == json!([path]))
        })
        .await;
    world.state().reports.clear();
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o111)).unwrap();
    world
        .until("two more scans", |s| {
            s.reports.iter().filter(|r| r["_tag"] != "Trash").count() >= 2
        })
        .await;
    let repeats = world
        .state()
        .reports
        .iter()
        .filter(|r| r["discoveredRoots"].is_array())
        .count();
    world.state().reports.clear();
    std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700)).unwrap();
    world
        .until("the next scans", |s| {
            latest_status(s, &path).is_some() || s.reports.len() >= 4
        })
        .await;
    world.stop().await;
    assert!(latest_status(&world.state(), &path).is_some());
    assert_eq!(repeats, 0);
}

#[tokio::test]
async fn a_link_is_the_only_route_to_a_healthy_main_checkout() {
    use std::os::unix::fs::PermissionsExt;
    let mut world = World::new().await;
    world.repository("Elsewhere/shop", None);
    let main = world.text_path("Elsewhere/shop");
    let tree = world.text_path("Projects/private/sale");
    world.git("Elsewhere/shop", &["worktree", "add", "-q", &tree]);
    world.start();
    world
        .until("the main checkout", |s| latest_status(s, &main).is_some())
        .await;
    world.stop().await;
    world.state().reports.clear();
    world.write("Elsewhere/shop/work", "changes", 0);
    let folder = world.path("Projects/private");
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o000)).unwrap();
    world.start();
    world
        .until("the partial report", |s| !s.reports.is_empty())
        .await;
    world.stop().await;
    std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700)).unwrap();
    {
        let state = world.state();
        assert_eq!(state.reports[0]["removedPaths"], json!([]));
        assert_eq!(state.reports[0]["unavailablePaths"], json!([tree]));
        assert_eq!(
            latest_status(&state, &main).unwrap()["untracked"]["total"],
            1
        );
    }
    world.state().reports.clear();
    let registrations = world.path("Elsewhere/shop/.git/worktrees");
    let link = registrations.join("sale/gitdir");
    std::fs::rename(&link, world.path("backlink")).unwrap();
    let parent = world.path("Projects/private");
    std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o000)).unwrap();
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world
        .until("two quiet passes", |s| s.reports.len() >= 3)
        .await;
    world.stop().await;
    std::fs::rename(world.path("backlink"), link).unwrap();
    std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(
        world
            .state()
            .reports
            .iter()
            .filter(|r| r["discoveredRoots"].is_array())
            .count(),
        1
    );
    world.state().reports.clear();
    std::fs::set_permissions(&registrations, std::fs::Permissions::from_mode(0o000)).unwrap();
    world.start();
    world
        .until("an incomplete registration list", |s| !s.reports.is_empty())
        .await;
    world.stop().await;
    std::fs::set_permissions(registrations, std::fs::Permissions::from_mode(0o700)).unwrap();
    let state = world.state();
    assert_eq!(state.reports[0]["removedPaths"], json!([]));
    assert_eq!(state.reports[0]["unavailablePaths"], json!([main, tree]));
}

#[tokio::test]
async fn moving_a_repo_names_the_clones_that_borrow_its_history() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    let orchard = world.text_path("Projects/orchard");
    let [shared, chained, relative, full] = ["shared", "chained", "relative", "full"]
        .map(|name| world.text_path(&format!("Projects/{name}")));
    world.git(
        "Projects",
        &["clone", "-q", "--shared", "orchard", "shared"],
    );
    world.git(
        "Projects",
        &["clone", "-q", "--shared", "shared", "chained"],
    );
    world.git(
        "Projects",
        &["clone", "-q", "--shared", "orchard", "relative"],
    );
    world.git("Projects", &["clone", "-q", "orchard", "full"]);
    world.write(
        "Projects/relative/.git/objects/info/alternates",
        "../../../orchard/.git/objects\n",
        0,
    );
    world.git(
        "Projects/shared",
        &["worktree", "add", "-q", "-b", "sale", "../sale"],
    );
    world.start();
    world
        .until("every clone", |s| {
            [&orchard, &shared, &chained, &relative, &full]
                .iter()
                .all(|path| latest_status(s, path).is_some())
        })
        .await;

    world.send_commands([&orchard, &full].map(|path| json!({"_tag":"Inspect", "requestId":path, "path":path, "worktree":null, "localOnly":true})).to_vec());
    world
        .until("both inspections", |s| s.inspections.len() == 2)
        .await;

    let inspections = world.state().inspections.clone();
    let of = |borrows: bool| {
        inspections
            .iter()
            .map(|result| &result["inspection"])
            .find(|found| found["borrowingClones"].is_object() == borrows)
            .unwrap_or_else(|| panic!("{inspections:?}"))
    };
    of(false);
    assert_eq!(
        of(true)["borrowingClones"],
        json!({"items": [chained, relative, shared], "total": 3})
    );
    assert_eq!(of(true)["deletionProblem"], Value::Null);

    world.send_commands([&orchard, &full].map(|path| json!({"_tag":"Inspect", "requestId":path, "path":path, "worktree":null, "borrowingClones":true})).to_vec());
    world
        .until("both lists of clones", |s| s.inspections.len() == 4)
        .await;
    let inspections = world.state().inspections.clone();
    for clones in [
        json!({"items": [chained, relative, shared], "total": 3}),
        json!({"items": [], "total": 0}),
    ] {
        assert!(
            inspections[2..].contains(&json!({"_tag": "BorrowingClones", "clones": clones})),
            "{inspections:?}"
        );
    }

    let fingerprint = &of(true)["fingerprint"];
    world.send(json!({"_tag":"RunAction","runId":"trash","request":{"_tag":"Trash","path":orchard,"fingerprint":fingerprint,"removeCaches":false}}));
    world
        .until("the repo in Trash", |s| !s.outcomes.is_empty())
        .await;
    assert_eq!(world.state().outcomes[0]["result"]["_tag"], "Trashed");
}

#[tokio::test]
async fn a_retired_worktree_stops_blocking_inspection_when_git_unregisters_it() {
    use std::os::unix::fs::PermissionsExt;
    let mut world = World::new().await;
    world.repository("Projects/main", None);
    let main = world.text_path("Projects/main");
    let tree = world.text_path("External/sale");
    world.git("Projects/main", &["worktree", "add", "-q", &tree]);
    world.start();
    world
        .until("the linked checkout", |s| latest_status(s, &tree).is_some())
        .await;
    world.stop().await;
    world.state().reports.clear();
    let folder = world.path("External");
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o000)).unwrap();
    world.start();
    world
        .until("the saved link", |s| {
            s.reports
                .iter()
                .any(|r| r["unavailablePaths"] == json!([tree]))
        })
        .await;
    world.send(json!({"_tag":"Inspect", "requestId":"inspection", "path":main, "worktree":null}));
    world
        .until("the first inspection", |s| !s.inspections.is_empty())
        .await;
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::rename(folder, world.path("Retired")).unwrap();
    world.git("Projects/main", &["worktree", "prune", "--expire=now"]);
    world.send(json!({"_tag":"Inspect", "requestId":"inspection", "path":main, "worktree":null}));
    world
        .until("the second inspection", |s| s.inspections.len() == 2)
        .await;
    world.stop().await;
    let state = world.state();
    assert_eq!(state.inspections[0]["_tag"], "Failed");
    assert_eq!(
        state.inspections[1]["_tag"], "Inspected",
        "{}",
        state.inspections[1]
    );
}

#[tokio::test]
async fn a_hidden_worktree_index_blocks_permanent_deletion_after_discovery() {
    let mut world = World::new().await;
    world.repository("Projects/main", None);
    let main = world.text_path("Projects/main");
    let tree = world.text_path("External/sale");
    world.git("Projects/main", &["worktree", "add", "-q", &tree]);
    std::fs::write(world.path("External/sale/item"), "staged").unwrap();
    world.git("External/sale", &["add", "item"]);
    std::fs::write(world.path("External/sale/item"), "later").unwrap();
    world.start();
    world
        .until("the staged checkout", |s| latest_status(s, &tree).is_some())
        .await;
    world.stop().await;
    world.state().reports.clear();
    std::fs::write(world.path("Projects/main/.git/worktrees/sale/gitdir"), "").unwrap();
    world.start();
    world
        .until("discovery with a broken registration", |s| {
            !s.reports.is_empty()
        })
        .await;
    world.send(json!({"_tag":"Inspect", "requestId":"inspection", "path":main, "worktree":null}));
    world
        .until("inspection of the main checkout", |s| {
            !s.inspections.is_empty()
        })
        .await;
    world.stop().await;
    let state = world.state();
    assert_eq!(
        state.inspections[0]["_tag"], "Inspected",
        "{}",
        state.inspections[0]
    );
    let message = state.inspections[0]["inspection"]["deletionProblem"]
        .as_str()
        .unwrap();
    assert!(
        message.contains("sale") && message.contains(&format!("git worktree repair '{tree}'")),
        "{message}"
    );
    assert!(latest_status(&state, &main).is_some_and(Value::is_object));
    assert!(latest_status(&state, &tree).is_some_and(Value::is_object));
    assert!(state.reports[0].get("unavailablePaths").is_none());
}

#[tokio::test]
async fn a_detached_commit_does_not_block_inspecting_a_separate_worktree() {
    for bare in [false, true] {
        let mut world = World::new().await;
        world.repository("source", None);
        let repo = if bare { "outside.git" } else { "Projects/main" };
        let main = world.text_path(repo);
        let tree = world.text_path("Projects/sale");
        let other = world.text_path("Projects/other");
        if bare {
            world.git("source", &["clone", "-q", "--bare", ".", &main]);
        } else {
            world.repository(repo, None);
        }
        world.git(repo, &["worktree", "add", "-q", "--detach", &tree]);
        world.git(repo, &["worktree", "add", "-q", &other]);
        world.git("Projects/sale", &["commit", "--allow-empty", "-m", "first"]);
        world.start();
        world
            .until("the linked checkouts", |s| {
                latest_status(s, &tree).is_some() && latest_status(s, &other).is_some()
            })
            .await;
        if bare {
            world.git("Projects/sale", &["branch", "rescued"]);
        } else {
            world.git(
                "Projects/sale",
                &["commit", "--allow-empty", "--amend", "-m", "replacement"],
            );
        }
        world.send(json!({"_tag":"Inspect", "requestId":"other", "path":main, "worktree":other}));
        world
            .until("worktree inspection", |s| !s.inspections.is_empty())
            .await;
        world.stop().await;
        assert_eq!(
            world.state().inspections[0]["_tag"],
            "WorktreeInspected",
            "bare={bare}"
        );
    }
}

#[tokio::test]
async fn an_archived_checkout_recovers_from_a_failed_status_read_between_discoveries() {
    recover_archive(ArchiveChange::Unchanged).await;
}

#[tokio::test]
async fn archive_recovery_reports_new_work_under_the_current_origin() {
    recover_archive(ArchiveChange::Origin).await;
}

#[tokio::test]
async fn archive_recovery_rechecks_a_replacement_without_an_identity() {
    recover_archive(ArchiveChange::Empty).await;
}

#[tokio::test]
async fn archive_recovery_follows_a_repaired_worktree_when_git_metadata_moves() {
    recover_archive(ArchiveChange::Moved).await;
}

#[tokio::test]
async fn archive_recovery_keeps_local_history_on_an_unborn_branch() {
    recover_archive(ArchiveChange::Unborn).await;
}

enum ArchiveChange {
    Unborn,
    Moved,
    Unchanged,
    Origin,
    Empty,
}

async fn recover_archive(change: ArchiveChange) {
    let mut world = World::new().await;
    let archived = world.text_path("Archive/meadow");
    if matches!(change, ArchiveChange::Unborn) {
        world.repository("Archive/meadow", None);
    } else if matches!(change, ArchiveChange::Origin | ArchiveChange::Empty) {
        world.repository(
            "Archive/meadow",
            Some("https://example.test/demo/original.git"),
        );
    } else {
        world.repository("Projects/orchard", None);
        world.git(
            "Projects/orchard",
            &[
                "init",
                "-q",
                "--separate-git-dir",
                &world.text_path("orchard.git"),
            ],
        );
        world.git("Projects/orchard", &["worktree", "add", "-q", &archived]);
    }
    world.repository("Projects/healthy", None);
    world.state().configuration["archiveFolder"] = json!(world.path("Archive"));
    world.state().configuration["schedule"]["dashboardVisible"] = json!(false);
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world
        .until("the archived checkout", |s| {
            latest_status(s, &archived).is_some()
        })
        .await;
    world.stop().await;
    let identity = latest_checkout(&world.state(), &archived).unwrap()["identity"].clone();
    world.state().reports.clear();
    world.program(
        "git",
        r#"#!/bin/sh
[ "$1" = -C ] && cd "$2"
case "$(pwd) $*" in
  *meadow*" status "*)
    if [ -e "$HOME/stall" ] && [ ! -e "$HOME/readable" ]; then
      if [ -e "$HOME/waiting" ]; then touch "$HOME/restarted"; fi
      touch "$HOME/waiting"
      while [ ! -e "$HOME/readable" ]; do sleep 0.05; done
      if [ -e "$HOME/fail-first" ]; then exit 1; fi
    fi
    if [ ! -e "$HOME/readable" ]; then
      echo "fatal: meadow: Permission denied" >&2
      exit 1
    fi ;;
esac
PATH="${PATH#*:}" exec git "$@"
"#,
    );
    world.start();
    world
        .until("the unavailable reading", |s| {
            s.reports
                .iter()
                .any(|r| r["unavailablePaths"] == json!([archived]))
        })
        .await;
    world.state().reports.clear();
    world.write("stall", "", 0);
    tokio::time::timeout(Duration::from_secs(20), async {
        while !world.path("waiting").exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the archive is retried");
    world.write("Projects/healthy/changed", "edits", 0);
    let healthy = world.text_path("Projects/healthy");
    let result = tokio::time::timeout(
        Duration::from_secs(15),
        world.until("a healthy report", |s| {
            latest_status(s, &healthy).is_some_and(|git| git["untracked"]["total"] == 1)
        }),
    )
    .await;
    world
        .until("two normal reports during the retry", |s| {
            s.reports.len() >= 3
        })
        .await;
    if matches!(change, ArchiveChange::Moved) {
        std::fs::rename(world.path("orchard.git"), world.path("moved.git")).unwrap();
        world.write(
            "Projects/orchard/.git",
            format!("gitdir: {}\n", world.text_path("moved.git")),
            0,
        );
        world.git("Projects/orchard", &["worktree", "repair", &archived]);
        world.write("Archive/meadow/work", "changed", 0);
        world.write("fail-first", "", 0);
    }
    let replacement = "https://example.test/demo/replacement.git";
    if matches!(change, ArchiveChange::Unborn) {
        world.git("Archive/meadow", &["switch", "--orphan", "new"]);
        world.write("Archive/meadow/work", "uncommitted", 0);
    } else if matches!(change, ArchiveChange::Empty) {
        std::fs::rename(world.path("Archive/meadow/.git"), world.path("previous")).unwrap();
        world.git("Archive/meadow", &["init", "-q", "-b", "main"]);
    } else if matches!(change, ArchiveChange::Origin) {
        world.git(
            "Archive/meadow",
            &["remote", "set-url", "origin", replacement],
        );
        world.write("Archive/meadow/work", "uncommitted", 0);
    }
    world.state().reports.clear();
    world.write("readable", "", 0);
    assert!(result.is_ok());
    world
        .until("the next status passes", |s| {
            latest_status(s, &archived).is_some()
                || s.reports.iter().any(|r| r["_tag"] == "Discovery")
                || s.reports.len() >= 5
        })
        .await;
    world.stop().await;
    let state = world.state();
    if matches!(change, ArchiveChange::Empty) {
        assert!(state.reports.iter().any(|r| r["_tag"] == "Discovery"));
        assert!(latest_checkout(&state, &archived).is_none());
        return;
    }
    assert!(latest_status(&state, &archived).is_some_and(Value::is_object));
    assert!(!world.path("restarted").exists());
    if matches!(change, ArchiveChange::Origin) {
        let recovered = state
            .reports
            .iter()
            .filter_map(|report| report.get("changed").or_else(|| report.get("checkouts")))
            .filter_map(Value::as_array)
            .flatten()
            .find(|checkout| checkout["path"] == archived)
            .unwrap();
        assert_eq!(recovered["originUrl"], replacement);
        assert_eq!(recovered["identity"]["path"], "demo/replacement");
        assert_eq!(recovered["status"]["git"]["untracked"]["total"], 1);
    } else if matches!(change, ArchiveChange::Unborn | ArchiveChange::Moved) {
        assert_eq!(
            latest_checkout(&state, &archived).unwrap()["identity"],
            identity
        );
        assert_eq!(
            latest_status(&state, &archived).unwrap()["untracked"]["total"],
            1
        );
    } else {
        assert!(state.reports.iter().all(|report| report["_tag"] == "Status" && report.get("discoveredRoots").is_none()));
    }
}

#[tokio::test]
async fn leftover_worktree_registration_allows_readings_but_blocks_deletion() {
    let mut world = World::new().await;
    world.repository("Projects/main", None);
    let main = world.text_path("Projects/main");
    let leftover = world.path("Projects/main/.git/worktrees/leftover");
    std::fs::create_dir_all(&leftover).unwrap();
    world.state().configuration["schedule"]["statusSeconds"] = json!(1);
    world.start();
    world.until("first scan", |s| !s.reports.is_empty()).await;
    assert!(latest_status(&world.state(), &main).is_some_and(Value::is_object));
    world.write("Projects/main/new", "changes", 0);
    world
        .until("the next reading", |s| {
            latest_status(s, &main).is_some_and(|git| git["untracked"]["total"] == 1)
        })
        .await;
    world.send(json!({"_tag":"RunAction","runId":"delete","request":{"_tag":"Delete","path":main,"fingerprint":"old","discardUniqueWork":true}}));
    world.until("the refusal", |s| !s.outcomes.is_empty()).await;
    let failure = world.state().outcomes[0].clone();
    assert_eq!(failure["_tag"], "Failed", "{failure}");
    let message = failure["message"].as_str().unwrap();
    assert!(
        message.contains("leftover") && message.contains("git worktree prune"),
        "{message}"
    );
    assert!(world.path("Projects/main/new").exists());
    std::fs::rename(leftover, world.path("old")).unwrap();
    world.write("Projects/main/.git/worktrees/.DS_Store", "data", 0);
    world.send(json!({"_tag":"Inspect","requestId":"file","path":main,"worktree":null}));
    world
        .until("inspection with a plain file", |s| {
            !s.inspections.is_empty()
        })
        .await;
    let inspected = world.state().inspections[0].clone();
    assert_eq!(inspected["_tag"], "Inspected", "{inspected}");
    assert_eq!(inspected["inspection"]["deletionProblem"], Value::Null);
    std::fs::rename(
        world.path("old"),
        world.path("Projects/main/.git/worktrees/leftover"),
    )
    .unwrap();
    world.send(json!({"_tag":"Inspect","requestId":"leftover","path":main,"worktree":null}));
    world
        .until("inspection before moving to Trash", |s| {
            s.inspections.len() == 2
        })
        .await;
    let result = world.state().inspections[1].clone();
    assert_eq!(result["_tag"], "Inspected", "{result}");
    assert_eq!(result["inspection"]["deletionProblem"], message);
    world.send(json!({"_tag":"RunAction","runId":"trash","request":{"_tag":"Trash","path":main,"fingerprint":result["inspection"]["fingerprint"],"removeCaches":false}}));
    world
        .until("the checkout in Trash", |s| s.outcomes.len() == 2)
        .await;
    assert_eq!(world.state().outcomes[1]["result"]["_tag"], "Trashed");
    let item = |s: &support::State| {
        s.reports
            .iter()
            .find_map(|r| r["items"][0]["id"].as_str().map(str::to_owned))
    };
    world.until("the Trash item", |s| item(s).is_some()).await;
    let id = item(&world.state()).unwrap();
    world.send(json!({"_tag":"RunAction","runId":"purge","request":{"_tag":"Purge","target":{"_tag":"Checkout","id":id}}}));
    world
        .until("the purge refusal", |s| s.outcomes.len() == 3)
        .await;
    world.stop().await;
    let purge = world.state().outcomes[2].clone();
    assert_eq!(purge["_tag"], "Failed", "{purge}");
    assert!(
        purge["message"].as_str().unwrap().contains("leftover"),
        "{purge}"
    );
}

#[tokio::test]
async fn a_completed_worktree_rebase_and_squash_do_not_block_trash() {
    let mut world = World::new().await;
    let repo = "Projects/main";
    let main = world.text_path(repo);
    let tree = world.text_path("External/sale");
    world.repository(repo, None);
    world.git(repo, &["worktree", "add", "-q", &tree]);
    world.write("External/sale/item", "feature", 0);
    world.git(&tree, &["add", "item"]);
    world.git(&tree, &["commit", "-qm", "feature"]);
    world.git(repo, &["commit", "--allow-empty", "-qm", "base"]);
    world.git(
        &tree,
        &[
            "-c",
            "sequence.editor=sed -i.bak -e '1s/^pick /edit /'",
            "rebase",
            "-i",
            "main",
        ],
    );
    world.start();
    world
        .until("the paused rebase", |s| {
            latest_status(s, &tree).is_some_and(|git| git["head"]["_tag"] == "Detached")
        })
        .await;
    world.stop().await;
    world.git(&tree, &["rebase", "--continue"]);
    world.git(repo, &["merge", "--squash", "sale"]);
    world.git(repo, &["commit", "-qm", "squashed"]);
    world.git(repo, &["worktree", "remove", &tree]);
    world.git(repo, &["branch", "-D", "sale"]);
    world.state().reports.clear();
    world.configure();
    world.start();
    world
        .until("the remaining main checkout", |s| {
            latest_status(s, &main).is_some()
        })
        .await;
    world.send(json!({"_tag":"Inspect","requestId":"cleanup","path":main,"worktree":null}));
    world
        .until("the checkout inspection", |s| !s.inspections.is_empty())
        .await;
    let result = world.state().inspections[0].clone();
    assert_eq!(result["_tag"], "Inspected", "{result}");
    world.send(json!({"_tag":"RunAction","runId":"trash","request":{"_tag":"Trash","path":main,"fingerprint":result["inspection"]["fingerprint"],"removeCaches":false}}));
    world
        .until("the checkout in Trash", |s| !s.outcomes.is_empty())
        .await;
    world.stop().await;
    let outcome = world.state().outcomes[0].clone();
    assert_eq!(outcome["result"]["_tag"], "Trashed", "{outcome}");
}

async fn request_archive(world: &World, main: &str) -> Value {
    let index = world.state().outcomes.len();
    world.send(json!({"_tag":"RunAction","runId":format!("archive-{index}"),"request":{"_tag":"Archive","path":main}}));
    world
        .until("the archive decision", |s| s.outcomes.len() > index)
        .await;
    world.state().outcomes[index].clone()
}

#[tokio::test]
async fn archive_ignores_an_empty_registration_folder_and_a_plain_file() {
    let mut world = World::new().await;
    world.repository("Projects/main", None);
    let main = world.text_path("Projects/main");
    std::fs::create_dir_all(world.path("Projects/main/.git/worktrees/leftover")).unwrap();
    world.write("Projects/main/.git/worktrees/.DS_Store", "data", 0);
    world.state().configuration["archiveFolder"] = json!(world.path("Archive"));
    world.start();
    world
        .until("the main checkout", |s| {
            latest_status(s, &main).is_some_and(Value::is_object)
        })
        .await;
    let outcome = request_archive(&world, &main).await;
    world.stop().await;
    assert_eq!(outcome["result"]["_tag"], "Archived", "{outcome}");
}

#[tokio::test]
async fn archive_preserves_a_linked_checkout_omitted_by_git() {
    for moved in [false, true] {
        let mut world = World::new().await;
        world.repository("Projects/main", None);
        let main = world.text_path("Projects/main");
        let tree = world.text_path("External/sale");
        world.git("Projects/main", &["worktree", "add", "-q", &tree]);
        world.write("External/sale/work", "untracked", 0);
        world.state().configuration["archiveFolder"] = json!(world.path("Archive"));
        world.start();
        world
            .until("the linked checkout", |s| {
                latest_status(s, &tree).is_some_and(|g| g["untracked"]["total"] == 1)
            })
            .await;
        world.stop().await;
        world.state().reports.clear();
        let tree = if moved {
            let renamed = world.text_path("Projects/renamed tree");
            std::fs::rename(&tree, &renamed).unwrap();
            std::fs::create_dir(world.path("Projects/main/.git/worktrees/leftover")).unwrap();
            renamed
        } else {
            std::fs::write(world.path("Projects/main/.git/worktrees/sale/gitdir"), "").unwrap();
            tree
        };
        world.start();
        world
            .until("the reading with a broken registration", |s| {
                latest_status(s, &tree).is_some_and(|g| g["untracked"]["total"] == 1)
            })
            .await;
        if !moved {
            use std::os::unix::fs::PermissionsExt;
            let pointer = world.path("External/sale/.git");
            std::fs::set_permissions(&pointer, std::fs::Permissions::from_mode(0o000)).unwrap();
            let denied = request_archive(&world, &main).await;
            std::fs::set_permissions(pointer, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert_eq!(denied["_tag"], "Failed", "{denied}");
            assert!(world.path("Projects/main/.git").is_dir());
        }
        let outcome = request_archive(&world, &main).await;
        assert_eq!(outcome["_tag"], "Failed", "{outcome}");
        let message = outcome["message"].as_str().unwrap();
        assert!(
            message.contains(&format!("git worktree repair '{tree}'")),
            "{message}"
        );
        if moved {
            let quoted = tree.replace('\'', r"'\''");
            assert!(
                message.contains(&format!("git worktree repair '{quoted}'")),
                "{message}"
            );
        }
        assert!(world.path("Projects/main/.git").is_dir());
        assert!(world.state().reports.iter().all(|report| {
            !report["removedPaths"]
                .as_array()
                .is_some_and(|paths| paths.contains(&json!(tree)))
        }));

        world.git(&main, &["worktree", "repair", &tree]);
        let result = request_archive(&world, &main).await;
        world.stop().await;
        assert_eq!(result["result"]["_tag"], "Archived", "{result}");
        let destination = result["result"]["worktrees"][0]["to"].as_str().unwrap();
        assert!(
            latest_status(&world.state(), destination)
                .is_some_and(|g| g["untracked"]["total"] == 1)
        );
    }
}

#[tokio::test]
async fn a_queued_pull_rechecks_the_branch_after_the_previous_fetch_finishes() {
    let mut world = World::new().await;
    let folder = "Projects/orchard";
    world.repository(folder, None);
    let path = world.text_path(folder);
    world.program(
        "git",
        r#"#!/bin/sh
case " $* " in
  *" fetch --all "*) while [ ! -e "$HOME/unblock-fetch" ]; do sleep 0.05; done ;;
esac
PATH="${PATH#*:}" exec git "$@"
"#,
    );
    world.start();
    world
        .until("first scan", |s| latest_status(s, &path).is_some())
        .await;
    let commit = latest_status(&world.state(), &path).unwrap()["lastCommit"]["sha"]
        .as_str()
        .unwrap()
        .to_string();
    let key = format!("root:{commit}");
    world.send(json!({"_tag":"RunAction","runId":"first","request":{"_tag":"Fetch","path":path}}));
    world
        .until("fetch started", |s| {
            s.requests.iter().any(|tag| tag == "ReportAction")
        })
        .await;
    let reports = world.state().reports.len();
    world.send_commands(vec![
        json!({
            "_tag":"RunAction","runId":"second",
            "request":{"_tag":"Pull","path":path,"repositoryKey":key},
            "guard":{"repositoryKey":key,"branch":"main","commit":commit}
        }),
        json!({"_tag":"Refresh"}),
    ]);
    world
        .until("refresh received behind the queued pull", |s| {
            s.reports.len() > reports
        })
        .await;
    assert!(world.state().outcomes.is_empty());
    world.git(folder, &["switch", "-c", "other"]);
    world.write("unblock-fetch", "go", 0);
    world
        .until("fetch and pull finish", |s| s.outcomes.len() == 2)
        .await;
    let outcomes = world.state().outcomes.clone();
    assert!(
        outcomes
            .iter()
            .any(|outcome| outcome["reason"]["_tag"] == "ChangedSinceInspection"),
        "{outcomes:?}"
    );
    world.stop().await;
}

#[tokio::test]
async fn guarded_stash_respects_the_archive_folder_even_with_a_matching_head() {
    let mut world = World::new().await;
    let folder = "Projects/Archive/orchard";
    world.repository(folder, None);
    world.write("Projects/Archive/orchard/notes", "keep", 0);
    world.state().configuration["archiveFolder"] = json!(world.path("Projects/Archive"));
    let path = world.text_path(folder);
    world.start();
    world
        .until("archived checkout scanned", |s| {
            latest_status(s, &path)
                .is_some_and(|status| status["untracked"]["items"] == json!(["notes"]))
        })
        .await;
    let commit = latest_status(&world.state(), &path).unwrap()["lastCommit"]["sha"]
        .as_str()
        .unwrap()
        .to_string();
    world.send(json!({
        "_tag":"RunAction","runId":"guarded-stash",
        "request":{"_tag":"Stash","path":path},
        "guard":{"repositoryKey":format!("root:{commit}"),"branch":"main","commit":commit,
            "changes":{"changed":[],"untracked":["notes"]}}
    }));
    world
        .until("stash skipped", |s| !s.outcomes.is_empty())
        .await;
    assert_eq!(
        world.state().outcomes[0]["reason"]["_tag"],
        "ChangedSinceInspection"
    );
    assert_eq!(
        std::fs::read_to_string(world.path("Projects/Archive/orchard/notes")).unwrap(),
        "keep"
    );
    world.stop().await;
}

async fn request_clone(world: &World, url: &str, destination: &str) -> Value {
    let index = world.state().outcomes.len();
    world.send(json!({
        "_tag":"RunAction","runId":format!("clone-{index}"),
        "request":{"_tag":"Clone","url":url,"destination":destination}
    }));
    world
        .until("the clone decision", |s| s.outcomes.len() > index)
        .await;
    world.state().outcomes[index].clone()
}

#[tokio::test]
async fn local_clone_rules_limit_hosts_and_resolved_destinations() {
    let mut world = World::new().await;
    world.repository("Projects/existing", None);
    std::fs::create_dir(world.path("Projects/team")).unwrap();
    std::os::unix::fs::symlink("../existing", world.path("Projects/team/link")).unwrap();
    world.write("config/policy.json", r#"{"allowedTiers":["git"]}"#, 0);
    world.program(
        "git",
        r#"#!/bin/sh
case " $* " in
  *" clone "*) printf '%s\n' "$@" > "$HOME/clone-args"; exit 0 ;;
esac
PATH="${PATH#*:}" exec git "$@"
"#,
    );
    world.start();
    world
        .until("a scan", |state| !state.reports.is_empty())
        .await;

    let old = request_clone(
        &world,
        "git@other.example.test:org/repo",
        "~/Projects/other",
    )
    .await;
    assert_eq!(old["result"]["_tag"], "Cloned", "{old}");
    let clone_args = || std::fs::read_to_string(world.path("clone-args")).unwrap();
    let original = clone_args();
    assert!(!original.contains("followRedirects"));
    assert!(!original.contains("--template="));
    let url = "https://code.example.test/org/repo.git";
    let target = "~/Projects/team/repo";
    let refuses = async |remote: &str, folder: &str, rule: &str| {
        let outcome = request_clone(&world, remote, folder).await;
        assert!(
            outcome["message"]
                .as_str()
                .is_some_and(|message| message.contains(rule)),
            "{outcome}"
        );
    };
    let file = "config/clone.json";
    world.write(file, r#"{"host":[]}"#, 0);
    world.write("config/policy.json", "broken policy", 0);
    let repaired = world
        .command(&["agent", "allow", "git"])
        .output()
        .await
        .unwrap();
    assert!(repaired.status.success());
    assert!(
        String::from_utf8_lossy(&repaired.stderr).contains("fleetfrog agent allow repositories")
    );
    let change = world
        .command(&["agent", "allow", "repositories"])
        .status()
        .await
        .unwrap();
    assert!(change.success());
    refuses(url, target, "clone.json").await;
    for invalid in [
        r#"{"hosts":null}"#,
        r#"{"destinations":"~/Projects"}"#,
        "null",
        "[]",
        "{",
    ] {
        world.write(file, invalid, 0);
        refuses(url, target, "clone.json").await;
    }
    world.write(
        file,
        r#"{"hosts":["Code.example.test"],"destinations":["~/Projects/team"]}"#,
        0,
    );
    for remote in [
        "git@other.example.test:org/repo",
        "https://code.example.test.other.test/org/repo",
        "other.example.test:org@code.example.test:repo",
        "git@code.example.test:org/[repo]",
        "ssh://git@code.example.test/org/%5Brepo%5D",
    ] {
        refuses(remote, target, "clone.hosts").await;
    }
    refuses(url, "~/Projects/teamwork/repo", "clone.destinations").await;
    refuses(url, "~/Projects/team/link/repo", "clone.destinations").await;

    for config in [
        "[includeIf \"gitdir:~/Projects/team/\"]\npath = ~/team-config\n",
        "[url \"https://other.example.test/\"]\ninsteadOf = https://code.example.test/\n",
        "[http \"https://code.example.test/\"]\nfollowRedirects = true\n",
    ] {
        world.write("gitconfig", config, 0);
        refuses(url, target, "clone.hosts").await;
    }
    assert_eq!(clone_args(), original);

    world.write("gitconfig", "", 0);
    let approved = request_clone(&world, url, target).await;
    assert_eq!(approved["result"]["_tag"], "Cloned", "{approved}");
    let args = clone_args();
    assert!(args.contains("http.followRedirects=false"), "{args}");
    assert!(args.contains("clone\n--template=\n"), "{args}");
    for ssh in [
        "git@code.example.test:org/repo",
        "ssh://git@code.example.test/org/repo",
    ] {
        let approved = request_clone(&world, ssh, target).await;
        assert_eq!(approved["result"]["_tag"], "Cloned", "{approved}");
    }

    world.write(file, r#"{"hosts":[]}"#, 0);
    refuses(url, target, "clone.hosts").await;
    world.write(file, r#"{"destinations":[]}"#, 0);
    refuses(url, target, "clone.destinations").await;

    world.stop().await;
}

fn discoveries(state: &support::State) -> Vec<(usize, usize)> {
    state
        .reports
        .iter()
        .filter(|report| report["_tag"] == "Discovery")
        .map(|report| {
            let count = |field: &str| report[field].as_array().unwrap().len();
            (count("roots"), count("checkouts"))
        })
        .collect()
}

#[tokio::test]
async fn turning_repositories_off_on_the_machine_hides_them_until_it_turns_them_back_on() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.start();
    world
        .until("the repository is found", |state| {
            discoveries(state).last() == Some(&(1, 1))
        })
        .await;
    let change = async |action: &str| {
        let change = world
            .command(&["agent", action, "repositories"])
            .status()
            .await
            .unwrap();
        assert!(change.success());
    };

    change("deny").await;
    world
        .until("nothing is reported", |state| {
            discoveries(state).last() == Some(&(0, 0))
        })
        .await;
    {
        let state = world.state();
        assert_eq!(
            state.advertised.last().unwrap()["permissions"]["repositories"],
            json!(false)
        );
        let last = |tag: &str| state.requests.iter().rposition(|request| request == tag);
        assert!(last("Advertise") < last("Report"), "{:?}", state.requests);
    }
    let refused = request_clone(
        &world,
        "https://code.example.test/org/repo.git",
        "~/Projects/repo",
    )
    .await;
    assert_eq!(refused["reason"]["_tag"], "RepositoriesOff", "{refused}");
    assert!(!world.path("Projects/repo").exists());

    change("allow").await;
    world
        .until("the repository returns", |state| {
            discoveries(state).last() == Some(&(1, 1))
        })
        .await;
    assert_eq!(
        world.state().advertised.last().unwrap()["permissions"]["repositories"],
        json!(true)
    );
    world.stop().await;
}

#[tokio::test]
async fn a_rescan_already_waiting_when_repositories_are_turned_off_reads_nothing() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.state().configuration["schedule"]["statusSeconds"] = json!(5);
    world.program(
        "git",
        r#"#!/bin/sh
echo "$PWD $*" >> "$HOME/git-calls"
case " $* " in
  *" status "*) while [ -e "$HOME/hold" ]; do touch "$HOME/holding"; sleep 0.05; done ;;
esac
PATH="${PATH#*:}" exec git "$@"
"#,
    );
    world.start();
    world
        .until("the repository is found", |state| {
            discoveries(state).last() == Some(&(1, 1))
        })
        .await;
    world.write("hold", "", 0);
    world.send(json!({"_tag": "Refresh"}));
    world
        .until("a scan is running", |_| world.path("holding").exists())
        .await;
    world.send(json!({"_tag": "Refresh"}));
    let denied = world
        .command(&["agent", "deny", "repositories"])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    world
        .until("the machine says so", |state| {
            state.advertised.last().is_some_and(|capabilities| {
                capabilities["permissions"]["repositories"] == json!(false)
            })
        })
        .await;
    world.state().reports.clear();
    std::fs::remove_file(world.path("hold")).unwrap();
    world
        .until("nothing is reported", |state| {
            discoveries(state).last() == Some(&(0, 0))
        })
        .await;
    let sent_after_denial = json!(world.state().reports).to_string();
    assert!(
        !sent_after_denial.contains("orchard"),
        "{sent_after_denial}"
    );

    std::fs::remove_file(world.path("git-calls")).unwrap();
    world.write("Projects/orchard/new-file", "", 0);
    world.send(json!({"_tag": "Refresh"}));
    let reported = discoveries(&world.state()).len();
    world
        .until("the next discovery", |state| {
            discoveries(state).len() > reported
        })
        .await;
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert!(!world.path("git-calls").exists());
    assert_eq!(discoveries(&world.state()).last(), Some(&(0, 0)));
    world.stop().await;
}

#[tokio::test]
async fn disk_use_leaves_repositories_out_while_a_scan_from_before_they_were_turned_off_runs() {
    let mut world = World::new_in(std::path::Path::new("/var/tmp")).await;
    world.program("docker", "#!/bin/sh\nexit 1\n");
    world.repository("Projects/orchard", None);
    world.repository("Archive/pears", None);
    let trash = if cfg!(target_os = "macos") {
        "Library/Application Support/FleetFrog/Trash"
    } else {
        ".local/share/fleetfrog/trash"
    };
    for folder in ["Archive/pears", trash] {
        world.write(&format!("{folder}/large"), vec![7; 1024 * 1024], 0);
    }
    world.state().configuration["archiveFolder"] = json!(world.text_path("Archive"));
    world.program(
        "git",
        r#"#!/bin/sh
case " $* " in
  *" status "*) while [ -e "$HOME/hold" ]; do touch "$HOME/holding"; sleep 0.05; done ;;
esac
PATH="${PATH#*:}" exec git "$@"
"#,
    );
    world.start();
    world
        .until("the repositories are found", |state| {
            discoveries(state).last() == Some(&(2, 2))
        })
        .await;
    world.write("hold", "", 0);
    world.send(json!({"_tag": "Refresh"}));
    world
        .until("a scan is running", |_| world.path("holding").exists())
        .await;
    let denied = world
        .command(&["agent", "deny", "repositories"])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    world
        .until("the machine says so", |state| {
            state.advertised.last().is_some_and(|capabilities| {
                capabilities["permissions"]["repositories"] == json!(false)
            })
        })
        .await;

    world.send(json!({"_tag": "MeasureDiskUse", "requestId": "after-denial"}));
    world
        .until("the disk is measured", |state| !state.disk_use.is_empty())
        .await;
    let measured = world.state().disk_use[0]["use"].clone();
    std::fs::remove_file(world.path("hold")).unwrap();

    assert_eq!(measured["checkouts"], json!([]), "{measured}");
    for kind in ["repositories", "rebuildable", "archive", "trash"] {
        let group = measured["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|group| group["kind"] == kind);
        assert_eq!(group.unwrap()["bytes"], 0, "{kind}: {measured}");
    }
    world.stop().await;
}

#[tokio::test]
async fn a_clone_that_finishes_after_repositories_are_turned_off_is_not_followed() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.program(
        "git",
        r#"#!/bin/sh
real() { PATH="${PATH#*:}" git "$@"; }
case " $* " in
  *" clone "*)
    touch "$HOME/cloning"
    while [ ! -e "$HOME/finish" ]; do sleep 0.05; done
    for destination; do :; done
    cp -R "$HOME/Projects/orchard/." "$destination"
    exit 0 ;;
esac
real "$@"
"#,
    );
    let allowed = world
        .command(&["agent", "allow", "git"])
        .status()
        .await
        .unwrap();
    assert!(allowed.success());
    world.start();
    world
        .until("the repository is found", |state| {
            discoveries(state).last() == Some(&(1, 1))
        })
        .await;
    world.send(json!({
        "_tag": "RunAction", "runId": "clone",
        "request": {
            "_tag": "Clone",
            "url": "https://code.example.test/org/lilypad.git",
            "destination": "~/Projects/lilypad"
        }
    }));
    world
        .until("the clone is running", |_| world.path("cloning").exists())
        .await;
    let denied = world
        .command(&["agent", "deny", "repositories"])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    world
        .until("nothing is reported", |state| {
            discoveries(state).last() == Some(&(0, 0))
        })
        .await;
    let reported = world.state().reports.len();

    world.write("finish", "", 0);
    world
        .until("the clone finishes", |state| !state.outcomes.is_empty())
        .await;

    assert_eq!(world.state().outcomes[0]["result"]["_tag"], "Cloned");
    assert!(
        world.state().reports[reported..]
            .iter()
            .all(|report| !report.to_string().contains("lilypad"))
    );
    world.stop().await;
}

#[tokio::test]
async fn a_trashed_checkout_stays_and_is_not_reported_while_repositories_are_off() {
    let mut world = World::new().await;
    let main = world.text_path("Projects/main");
    world.repository("Projects/main", None);
    world.start();
    world
        .until("the repository is found", |state| {
            discoveries(state).last() == Some(&(1, 1))
        })
        .await;
    world.send(json!({"_tag":"Inspect","requestId":"main","path":main,"worktree":null}));
    world
        .until("the inspection", |state| !state.inspections.is_empty())
        .await;
    let fingerprint = world.state().inspections[0]["inspection"]["fingerprint"].clone();
    world.send(json!({"_tag":"RunAction","runId":"trash","request":{"_tag":"Trash","path":main,"fingerprint":fingerprint,"removeCaches":false}}));
    let trashed = |state: &support::State| {
        state
            .reports
            .iter()
            .rfind(|report| report["_tag"] == "Trash")
            .and_then(|report| report["items"][0]["id"].as_str().map(str::to_owned))
    };
    world
        .until("the Trash item", |state| trashed(state).is_some())
        .await;
    let id = trashed(&world.state()).unwrap();

    world
        .command(&["agent", "deny", "repositories"])
        .status()
        .await
        .unwrap();
    world
        .until("nothing is reported", |state| {
            discoveries(state).last() == Some(&(0, 0))
        })
        .await;
    world.state().reports.clear();
    let purge = json!({"_tag":"RunAction","runId":"purge","request":{"_tag":"Purge","target":{"_tag":"Checkout","id":id}}});
    world.send(purge.clone());
    world
        .until("the refusal", |state| state.outcomes.len() == 2)
        .await;
    assert_eq!(
        world.state().outcomes[1]["reason"]["_tag"],
        "RepositoriesOff"
    );
    world.send(json!({"_tag": "Refresh"}));
    world
        .until("another discovery", |state| !discoveries(state).is_empty())
        .await;
    assert_eq!(trashed(&world.state()), None);

    world
        .command(&["agent", "allow", "repositories"])
        .status()
        .await
        .unwrap();
    world
        .until("the Trash is reported again", |state| {
            trashed(state).as_ref() == Some(&id)
        })
        .await;
    world.send(purge);
    world
        .until("the deletion", |state| state.outcomes.len() == 3)
        .await;
    assert_eq!(world.state().outcomes[2]["result"]["_tag"], "Purged");
    world.stop().await;
}

#[tokio::test]
async fn a_damaged_policy_stops_reading_repositories_and_leaves_the_trash_unreported() {
    let mut world = World::new().await;
    world.repository("Projects/orchard", None);
    world.start();
    world
        .until("the repository and the Trash are reported", |state| {
            discoveries(state).last() == Some(&(1, 1))
                && state.reports.iter().any(|report| report["_tag"] == "Trash")
        })
        .await;
    let policy = world.path("config/policy.json");
    let saved = std::fs::read(&policy).unwrap();

    world.write("config/policy.json", "{damaged", 0);
    world
        .until("the agent stops reading", |state| {
            discoveries(state).last() == Some(&(0, 0))
        })
        .await;
    {
        let mut state = world.state();
        assert_eq!(
            state.advertised.last().unwrap()["policyReadable"],
            json!(false)
        );
        state.reports.clear();
    }
    world.send(json!({"_tag": "Refresh"}));
    world
        .until("another discovery", |state| !discoveries(state).is_empty())
        .await;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert!(
        world
            .state()
            .reports
            .iter()
            .all(|report| report["_tag"] != "Trash")
    );

    std::fs::write(&policy, saved).unwrap();
    world
        .until("the repository returns", |state| {
            discoveries(state).last() == Some(&(1, 1))
        })
        .await;
    world.stop().await;
}

#[tokio::test]
async fn disk_use_names_no_folders_once_repositories_are_turned_off_while_it_measures() {
    let mut world = World::new_in(std::path::Path::new("/var/tmp")).await;
    world.program(
        "docker",
        r#"#!/bin/sh
while [ -e "$HOME/hold" ]; do touch "$HOME/holding"; sleep 0.05; done
exit 1
"#,
    );
    world.write("hold", "", 0);
    world.start();
    world
        .until("the agent reports", |state| !state.reports.is_empty())
        .await;
    world.send(json!({"_tag": "MeasureDiskUse", "requestId": "before-denial"}));
    world
        .until("the disk is being measured", |_| {
            world.path("holding").exists()
        })
        .await;
    let denied = world
        .command(&["agent", "deny", "repositories"])
        .status()
        .await
        .unwrap();
    assert!(denied.success());
    std::fs::remove_file(world.path("hold")).unwrap();
    world
        .until("the disk is measured", |state| !state.disk_use.is_empty())
        .await;

    let measured = world.state().disk_use[0]["use"].clone();
    assert!(measured["groups"].is_array(), "{measured}");
    assert!(measured["largeItems"].is_null(), "{measured}");
    world.stop().await;
}
