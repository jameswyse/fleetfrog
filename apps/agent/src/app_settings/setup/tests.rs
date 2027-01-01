use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

use super::*;

fn home() -> PathBuf {
    PathBuf::from(paths::home())
}

fn isolated(name: &str) -> bool {
    if !super::super::tests::isolated(format!("app_settings::setup::tests::{name}")) {
        return false;
    }
    for (tool, script) in [
        (
            "launchctl",
            r#"echo "$1" >> "$HOME/calls"
if [ "$1" = bootstrap ]; then
    /bin/cp -R "$FLEETFROG_CONFIG_DIR" "$HOME/before-start"
fi
test ! -e "$HOME/fail""#,
        ),
        ("git", "echo git >> \"$HOME/probes\""),
        ("gh", "echo gh >> \"$HOME/probes\""),
    ] {
        let path = home().join(tool);
        fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    true
}

async fn connect(choices: Choices) -> (Result<(), String>, Value, Vec<Value>) {
    pair_with_reply(choices, true).await
}

async fn pair_with_reply(
    mut choices: Choices,
    reply_sent: bool,
) -> (Result<(), String>, Value, Vec<Value>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let code = URL_SAFE_NO_PAD.encode(
        json!({
            "agentUrl":format!("ws://{}",listener.local_addr().unwrap()),
            "code":"fixture","certificateFingerprint":null
        })
        .to_string(),
    );
    choices.code = Some(format!("ffp1_{code}"));
    let (progress, messages) = mpsc::channel();
    let (_confirm, confirmations) = channel::unbounded_channel();
    let (_cancel, cancelled) = oneshot::channel();
    let mut connection = Connection {
        progress,
        confirmations,
    };
    let expected = choices.excluded.clone();
    let hub = async {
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
        assert!(!service::is_installed());
        assert!(!home().join("calls").exists());
        assert!(PathBuf::from(policy::policy_path()).is_file());
        assert_eq!(defaults()["unconfirmed"], true);
        let folders = private_folders::load().unwrap().paths();
        assert!(expected.iter().all(|path| folders.contains(path)));
        if !reply_sent {
            return serde_json::from_slice::<Value>(&body).unwrap()["payload"].clone();
        }
        let reply = json!({"_tag":"Exit","exit":{"_tag":"Success","value":{
            "machineId":"00000000-0000-0000-0000-000000000000","token":"fixture",
            "features":{"repositories":true,"sessions":false}
        }}})
        .to_string();
        reader
            .get_mut()
            .write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
                    reply.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        serde_json::from_slice::<Value>(&body).unwrap()["payload"].clone()
    };
    let (result, request) = tokio::time::timeout(std::time::Duration::from_secs(20), async {
        tokio::join!(connection.run(choices, cancelled), hub)
    })
    .await
    .unwrap();
    (result, request, messages.try_iter().collect())
}

fn before_start(name: &str) -> Value {
    serde_json::from_slice(&fs::read(home().join("before-start").join(name)).unwrap()).unwrap()
}

#[tokio::test]
async fn all_off_is_explicit_before_the_first_launch() {
    if !isolated("all_off_is_explicit_before_the_first_launch") {
        return;
    }
    assert!(needed());
    let (result, request, _) = connect(Choices {
        git: true,
        cleanup: true,
        control: true,
        container_cleanup: true,
        ..Choices::default()
    })
    .await;
    result.unwrap();
    assert_eq!(request["suggestedRoots"], json!([]));
    assert!(request["info"]["system"]["versions"]["git"].is_null());
    assert!(!home().join("probes").exists());
    let policy = before_start("policy.json");
    assert_eq!(policy["allowedTiers"], json!(["update"]));
    assert_eq!(
        policy["deniedTiers"].as_array().unwrap().len(),
        Tier::ALL.len() - 1
    );
    assert_eq!(before_start("agent.json")["token"], "fixture");
    assert_eq!(
        fs::read_to_string(home().join("calls")).unwrap(),
        "bootstrap\nkickstart\n"
    );
    assert!(needed());
    message(Some("complete"));
    assert!(!needed());
    let job = fs::read_to_string(service::launch_agent().unwrap().path).unwrap();
    assert!(job.contains(&config::config_directory()));
}

#[tokio::test]
async fn retries_only_launch_with_the_original_grants_and_exclusions() {
    if !isolated("retries_only_launch_with_the_original_grants_and_exclusions") {
        return;
    }
    assert!(message(Some("leaveOut /Users/finch/Private"))["problem"].is_null());
    policy::change_policy(&[], &[Tier::Update]).unwrap();
    fs::write(home().join("fail"), "").unwrap();
    let (result, _, steps) = connect(Choices {
        sessions: true,
        containers: true,
        control: true,
        files: true,
        excluded: vec!["/Users/finch/Private".into()],
        ..Choices::default()
    })
    .await;
    assert!(result.is_err());
    let settings = before_start("policy.json");
    assert_eq!(
        settings["allowedTiers"],
        json!(["sessions", "containers", "container-control"])
    );
    assert_eq!(
        before_start("private-folders.json")["folders"][0]["path"],
        "/Users/finch/Private"
    );
    assert_eq!(steps.last().unwrap()["sessionsOff"], true);
    assert_eq!(steps.last().unwrap()["reposOff"], false);
    assert!(needed());
    assert_eq!(defaults()["resume"], true);
    fs::rename(home().join("fail"), home().join("retry")).unwrap();
    let (progress, messages) = mpsc::channel();
    let (_confirm, confirmations) = channel::unbounded_channel();
    let (_cancel, cancelled) = oneshot::channel();
    Connection {
        progress,
        confirmations,
    }
    .run(Choices::default(), cancelled)
    .await
    .unwrap();
    assert_eq!(messages.try_recv().unwrap()["files"], true);
    assert!(needed());
    message(Some("complete"));
    assert!(!needed());
    assert!(policy::load_policy().unwrap().allows(Tier::Sessions));
    assert_eq!(
        private_folders::load().unwrap().paths(),
        ["/Users/finch/Private"]
    );
}

#[tokio::test]
async fn a_failed_setup_write_does_not_leave_a_pairing_or_a_job() {
    if !isolated("a_failed_setup_write_does_not_leave_a_pairing_or_a_job") {
        return;
    }
    fs::create_dir_all(pending_path()).unwrap();
    let (progress, _) = mpsc::channel();
    let (_confirm, confirmations) = channel::unbounded_channel();
    let (_cancel, cancelled) = oneshot::channel();
    let result = Connection {
        progress,
        confirmations,
    }
    .run(Choices::default(), cancelled)
    .await;
    assert!(result.unwrap_err().contains("save setup"));
    assert!(config::load_agent_config().unwrap().is_none());
    assert!(!service::is_installed());
    assert!(needed());
    assert!(!home().join("calls").exists());
}

#[test]
fn start_refuses_a_different_registered_copy_and_offers_to_register_this_one() {
    if !isolated("start_refuses_a_different_registered_copy_and_offers_to_register_this_one") {
        return;
    }
    assert!(service::register_app().is_ok());
    let path = service::launch_agent().unwrap().path;
    let plist = fs::read_to_string(&path).unwrap().replace(
        service::agent_executable().unwrap().to_str().unwrap(),
        "/Applications/Old.app/Contents/MacOS/FleetFrog",
    );
    fs::write(&path, plist).unwrap();
    assert!(!needed());
    let problem = super::super::start(false).unwrap_err();
    assert!(problem.contains("Register and start"));
    assert!(!home().join("calls").exists());
    super::super::start(true).unwrap();
    assert!(!super::super::needs_registration());
    assert_eq!(
        fs::read_to_string(home().join("calls")).unwrap(),
        "bootout\nbootstrap\n"
    );
}

#[tokio::test]
async fn cancelling_plain_http_does_not_authorise_another_address() {
    let (progress, messages) = mpsc::channel();
    let (_confirm, confirmations) = channel::unbounded_channel();
    let mut connection = Connection {
        progress,
        confirmations,
    };
    for address in ["http://pond.example", "http://pond.example:8080"] {
        let choices = Choices {
            address: address.into(),
            ..Choices::default()
        };
        let mut approval = std::pin::pin!(connection.approve(&choices));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(10), &mut approval)
                .await
                .is_err()
        );
        assert_eq!(
            messages.try_recv().unwrap(),
            json!({"step":"http","address":address})
        );
    }
}

#[tokio::test]
async fn confirming_one_port_twice_does_not_confirm_the_agent_port() {
    let (progress, _) = mpsc::channel();
    let (confirm, confirmations) = channel::unbounded_channel();
    let mut connection = Connection {
        progress,
        confirmations,
    };
    let hub = "http://pond.example";
    let agent = "http://pond.example:8080";
    confirm.send(hub.to_owned()).unwrap();
    confirm.send(hub.to_owned()).unwrap();
    connection.confirm(hub).await.unwrap();
    drop(confirm);
    assert!(connection.confirm(agent).await.is_err());
}

#[test]
fn damaged_permissions_are_never_replaced_by_setup() {
    if !isolated("damaged_permissions_are_never_replaced_by_setup") {
        return;
    }
    policy::change_policy(&[], &[Tier::Sessions]).unwrap();
    fs::write(policy::policy_path(), "damaged").unwrap();
    assert!(Choices::default().save().is_err());
    assert_eq!(
        fs::read_to_string(policy::policy_path()).unwrap(),
        "damaged"
    );
    assert!(!service::is_installed());
}

#[test]
fn selected_features_only_allow_the_actions_the_person_chose() {
    if !isolated("selected_features_only_allow_the_actions_the_person_chose") {
        return;
    }
    let choices = Choices {
        repositories: true,
        git: true,
        cleanup: false,
        containers: true,
        control: false,
        container_cleanup: true,
        files: true,
        ..Choices::default()
    };
    choices.save().unwrap();
    let saved = policy::load_policy().unwrap();
    for tier in Tier::ALL {
        assert_eq!(
            saved.allows(tier),
            matches!(
                tier,
                Tier::Repositories
                    | Tier::Git
                    | Tier::Containers
                    | Tier::ContainerCleanup
                    | Tier::Update
            )
        );
    }
    assert_eq!(defaults()["cleanup"], false);
}

#[tokio::test]
async fn a_lost_reply_keeps_the_choices_and_never_reuses_a_code_or_launches_an_agent() {
    if !isolated("a_lost_reply_keeps_the_choices_and_never_reuses_a_code_or_launches_an_agent") {
        return;
    }
    assert!(message(Some("leaveOut /Users/finch/Private"))["problem"].is_null());
    let choices = Choices {
        sessions: true,
        containers: true,
        files: true,
        excluded: vec!["/Users/finch/Private".into()],
        ..Choices::default()
    };
    let (result, _, steps) = pair_with_reply(choices, false).await;
    result.unwrap();
    assert_eq!(steps.last().unwrap()["step"], "unconfirmed");
    assert!(config::load_agent_config().unwrap().is_none());
    assert!(!service::is_installed());
    assert!(!home().join("calls").exists());
    assert_eq!(defaults()["unconfirmed"], true);
    let saved = defaults()["draft"].clone();
    assert_eq!(saved["code"], "");
    assert_eq!(saved["files"], true);
    assert_eq!(saved["containers"], true);
    assert_eq!(saved["sessions"], true);
    assert!(policy::load_policy().unwrap().allows(Tier::Sessions));
    assert_eq!(
        private_folders::load().unwrap().paths(),
        ["/Users/finch/Private"]
    );
    assert!(saved.get("excluded").is_none());
    assert_eq!(defaults()["leftOut"], json!(["/Users/finch/Private"]));
    let mut retry: Choices = serde_json::from_value(saved).unwrap();
    retry.sessions = false;
    assert!(message(Some("leaveOut /Users/finch/Work"))["problem"].is_null());
    assert!(!policy::load_policy().unwrap().allows(Tier::Sessions));
    assert!(message(Some("include /Users/finch/Private"))["problem"].is_null());
    retry.excluded = vec!["/Users/finch/Work".into()];
    connect(retry).await.0.unwrap();
    assert!(!policy::load_policy().unwrap().allows(Tier::Sessions));
    assert_eq!(
        private_folders::load().unwrap().paths(),
        ["/Users/finch/Work"]
    );
    assert_eq!(
        before_start("private-folders.json")["folders"][0]["path"],
        "/Users/finch/Work"
    );
    assert_eq!(before_start("agent.json")["token"], "fixture");
    assert!(policy::load_policy().unwrap().allows(Tier::Containers));
    assert_eq!(defaults()["leftOut"], json!(["/Users/finch/Work"]));
    assert_eq!(defaults()["resume"], true);
}

#[tokio::test]
async fn the_browser_flow_saves_choices_before_asking_to_contact_the_hub() {
    if !isolated("the_browser_flow_saves_choices_before_asking_to_contact_the_hub") {
        return;
    }
    assert!(message(Some("leaveOut /Users/finch/Private"))["problem"].is_null());
    let (progress, messages) = mpsc::channel();
    let (_confirm, confirmations) = channel::unbounded_channel();
    let (cancel, cancelled) = oneshot::channel();
    let mut connection = Connection {
        progress,
        confirmations,
    };
    let choices = Choices {
        address: "http://pond.example".into(),
        sessions: true,
        excluded: vec!["/Users/finch/Private".into()],
        ..Choices::default()
    };
    let mut task = std::pin::pin!(connection.run(choices, cancelled));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(20), &mut task)
            .await
            .is_err()
    );
    assert_eq!(messages.try_recv().unwrap()["step"], "http");
    let saved = defaults()["draft"].clone();
    assert_eq!(defaults()["unconfirmed"], false);
    assert_eq!(saved["sessions"], true);
    assert_eq!(saved["git"], false);
    assert!(saved.get("excluded").is_none());
    assert_eq!(defaults()["leftOut"], json!(["/Users/finch/Private"]));
    assert!(policy::load_policy().unwrap().allows(Tier::Sessions));
    assert_eq!(
        private_folders::load().unwrap().paths(),
        ["/Users/finch/Private"]
    );
    cancel.send(()).unwrap();
    task.await.unwrap();
    assert!(config::load_agent_config().unwrap().is_none());
    assert!(!service::is_installed());
}

#[test]
fn reopening_and_retrying_use_the_live_exclusions_including_cli_edits() {
    if !isolated("reopening_and_retrying_use_the_live_exclusions_including_cli_edits") {
        return;
    }
    assert!(message(Some("leaveOut /Users/finch/Private"))["problem"].is_null());
    assert!(!std::path::Path::new(&pending_path()).exists());
    assert_eq!(defaults()["leftOut"], json!(["/Users/finch/Private"]));
    let mut choices = Choices {
        sessions: true,
        excluded: vec!["/Users/finch/Private".into()],
        ..Choices::default()
    };
    choices.save().unwrap();
    assert!(
        private_folders::share("/Users/finch/Private")
            .unwrap()
            .is_ok()
    );
    private_folders::keep("/Users/finch/Private").unwrap();
    private_folders::keep("/Users/finch/Other").unwrap();
    assert!(choices.save().unwrap_err().contains("changed"));
    assert!(!policy::load_policy().unwrap().allows(Tier::Sessions));
    assert_eq!(
        message(Some("leaveOut /Users/finch/Work"))["leftOut"],
        json!([
            "/Users/finch/Other",
            "/Users/finch/Private",
            "/Users/finch/Work"
        ])
    );
    assert_eq!(
        message(Some("include /Users/finch/Work"))["leftOut"],
        json!(["/Users/finch/Other", "/Users/finch/Private"])
    );
    choices.excluded = serde_json::from_value(defaults()["leftOut"].clone()).unwrap();
    choices.save().unwrap();
    assert!(policy::load_policy().unwrap().allows(Tier::Sessions));
    assert_eq!(
        private_folders::load().unwrap().paths(),
        ["/Users/finch/Other", "/Users/finch/Private"]
    );
}

#[test]
fn a_failed_exclusion_on_retry_leaves_sessions_off() {
    if !isolated("a_failed_exclusion_on_retry_leaves_sessions_off") {
        return;
    }
    let choices = Choices {
        sessions: true,
        ..Choices::default()
    };
    choices.save().unwrap();
    assert!(policy::load_policy().unwrap().allows(Tier::Sessions));
    fs::write(private_folders::list_path(), "{").unwrap();
    let failed = message(Some("leaveOut /Users/finch/Private"));
    assert!(
        failed["problem"]
            .as_str()
            .unwrap()
            .contains("Session sharing is off")
    );
    assert!(!policy::load_policy().unwrap().allows(Tier::Sessions));
    assert!(choices.save().is_err());
    assert!(!policy::load_policy().unwrap().allows(Tier::Sessions));
    assert_eq!(
        fs::read_to_string(private_folders::list_path()).unwrap(),
        "{"
    );
    assert!(!service::is_installed());
}

#[test]
fn finder_tools_reach_pairing_registration_and_reinstallation() {
    if !isolated("finder_tools_reach_pairing_registration_and_reinstallation") {
        return;
    }
    let bin = home().join(".orbstack/bin");
    fs::create_dir_all(&bin).unwrap();
    let gh = bin.join("gh");
    fs::rename(home().join("gh"), &gh).unwrap();
    fs::write(&gh, "#!/bin/sh\necho reedfrog\n").unwrap();
    let (result, request, _) = crate::runtime().block_on(connect(Choices {
        repositories: true,
        ..Choices::default()
    }));
    result.unwrap();
    let path = service::launch_agent().unwrap().path;
    let first = fs::read_to_string(&path).unwrap();
    message(Some("complete"));
    fs::rename(&path, home().join("removed.plist")).unwrap();
    assert!(!needed());
    assert!(super::super::needs_registration());
    super::super::start(true).unwrap();
    assert!(first.contains(bin.to_str().unwrap()));
    assert_eq!(first, fs::read_to_string(path).unwrap());
    assert_eq!(request["info"]["githubCli"]["login"], "reedfrog");
}
