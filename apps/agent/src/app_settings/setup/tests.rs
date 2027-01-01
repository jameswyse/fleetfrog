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
    choices: Choices,
    reply_sent: bool,
) -> (Result<(), String>, Value, Vec<Value>) {
    pair_at(choices, false, reply_sent).await
}

async fn pair_at(
    mut choices: Choices,
    same_address: bool,
    reply_sent: bool,
) -> (Result<(), String>, Value, Vec<Value>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let changing = choices.changing.is_some();
    if same_address {
        let mut paired = config::load_agent_config().unwrap().unwrap();
        paired.agent_url = format!("ws://{}", listener.local_addr().unwrap());
        config::save_agent_config(&paired).unwrap();
    }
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
        if home().join("loaded").exists() || home().join("stopped").exists() {
            assert!(home().join("stopped").exists());
        } else {
            assert_eq!(service::is_installed(), changing);
            assert!(!home().join("calls").exists());
        }
        assert!(PathBuf::from(policy::policy_path()).is_file());
        if changing {
            assert_eq!(config::load_agent_config().unwrap().unwrap().token, "old");
            assert!(policy::load_policy().unwrap().allows(Tier::Send));
        } else {
            assert_eq!(defaults()["unconfirmed"], true);
        }
        let folders = private_folders::load().unwrap().paths();
        assert!(expected.iter().all(|path| folders.contains(path)));
        if home().join("block-save").exists() {
            fs::rename(pending_path(), home().join("draft")).unwrap();
            fs::create_dir(pending_path()).unwrap();
        }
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
    assert!(service::register_app(std::env::var("PATH").unwrap()).is_ok());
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

#[test]
fn registering_from_settings_keeps_the_login_search_path() {
    if !isolated("registering_from_settings_keeps_the_login_search_path") {
        return;
    }
    let tools = home().join("custom/bin");
    let shell = home().join("shell");
    fs::create_dir_all(&tools).unwrap();
    fs::write(
        &shell,
        format!(
            "#!/bin/sh\nprintf '\\0{}:/usr/bin:/bin\\0'\n",
            tools.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&shell, fs::Permissions::from_mode(0o700)).unwrap();
    unsafe { std::env::set_var("SHELL", &shell) };
    config::save_agent_config(&AgentConfig {
        agent_url: "wss://previous.example".into(),
        machine_id: "11111111-1111-4111-8111-111111111111".into(),
        token: "old".into(),
        certificate_pem: None,
    })
    .unwrap();

    super::super::start(true).unwrap();

    let service = fs::read_to_string(service::launch_agent().unwrap().path).unwrap();
    assert!(service.contains(tools.to_str().unwrap()), "{service}");
}

fn set_up_previous(machine: &str) -> Choices {
    use crate::transfer::access;
    config::save_agent_config(&AgentConfig {
        agent_url: "wss://previous.example".into(),
        machine_id: machine.into(),
        token: "old".into(),
        certificate_pem: None,
    })
    .unwrap();
    policy::change_policy(&[Tier::Repositories, Tier::Sessions, Tier::Management], &[]).unwrap();
    private_folders::keep("/Private").unwrap();
    let send = home().join("Outbox");
    fs::create_dir_all(&send).unwrap();
    access::set_up(
        access::Group::New,
        &[(Tier::Send, send.to_string_lossy().into_owned())],
    )
    .unwrap();
    assert!(service::register_app("/bin:/tools".into()).is_ok());
    fs::write(home().join("launchctl"),r#"#!/bin/sh
echo "$1" >> "$HOME/calls"
case "$1" in
 print) test ! -e "$HOME/stopped" || exit 113 ;;
 bootout) /bin/cp "$FLEETFROG_CONFIG_DIR/private-folders.json" "$HOME/at-stop"; touch "$HOME/stopped" ;;
 bootstrap) /bin/cp -R "$FLEETFROG_CONFIG_DIR" "$HOME/before-start" ;;
esac
"#).unwrap();
    Choices {
        changing: Some(machine.into()),
        excluded: vec!["/Private".into()],
        additions: vec!["/Second".into()],
        sessions: true,
        files: true,
        ..Choices::default()
    }
}

#[test]
fn quitting_waits_for_consent_during_a_transfer_and_keeps_the_installation() {
    if !isolated("quitting_waits_for_consent_during_a_transfer_and_keeps_the_installation") {
        return;
    }
    set_up_previous("11111111-1111-4111-8111-111111111111");
    let job = service::launch_agent().unwrap();
    let files = [
        job.path,
        config::config_path(),
        policy::policy_path(),
        crate::transfer::access::file(),
    ];
    let before = files.each_ref().map(|path| fs::read(path).unwrap());
    let quit = |cancel| {
        serde_json::from_str::<Value>(&super::super::answer(Some(
            &json!({"quit": cancel}).to_string(),
        )))
        .unwrap()
    };
    let calls = || fs::read_to_string(home().join("calls")).unwrap();
    let update = crate::update::settings_lock(true).unwrap();
    assert_eq!(quit(false)["updating"], true);
    assert!(!home().join("calls").exists());
    drop(update);
    let _transfer = crate::transfer::try_lock().unwrap().unwrap();
    assert_eq!(quit(false)["confirmQuit"], true);
    assert_eq!(calls(), "print\n");
    assert_eq!(quit(true)["problem"], Value::Null);
    assert_eq!(calls(), "print\nprint\nbootout\nprint\n");
    super::super::start_on_open();
    let stopped = quit(false);
    assert_eq!(stopped["problem"], Value::Null);
    assert_eq!(stopped["confirmQuit"], false);
    assert_eq!(calls(), "print\nprint\nbootout\nprint\nprint\n");
    assert_eq!(files.each_ref().map(|path| fs::read(path).unwrap()), before);
}

#[tokio::test]
async fn changing_hub_keeps_the_previous_connection_until_approval_and_requires_linking_again() {
    if !isolated(
        "changing_hub_keeps_the_previous_connection_until_approval_and_requires_linking_again",
    ) {
        return;
    }
    use crate::transfer::access;
    let choices = set_up_previous("11111111-1111-4111-8111-111111111111");
    let previous = fs::read(private_folders::list_path()).unwrap();
    let code = access::linking_code().unwrap();
    let (result, request, _) = connect(choices).await;
    result.unwrap();
    assert_eq!(request["suggestedRoots"], json!([]));
    assert!(!home().join("probes").exists());
    assert_eq!(fs::read(home().join("at-stop")).unwrap(), previous);
    assert_eq!(before_start("agent.json")["token"], "fixture");
    assert_eq!(
        before_start("private-folders.json"),
        serde_json::from_slice::<Value>(&fs::read(private_folders::list_path()).unwrap()).unwrap()
    );
    assert_eq!(
        private_folders::load().unwrap().paths(),
        ["/Private", "/Second"]
    );
    let current = policy::load_policy().unwrap();
    assert!(current.allows(Tier::Sessions));
    for tier in [
        Tier::Repositories,
        Tier::Management,
        Tier::Send,
        Tier::Receive,
    ] {
        assert!(!current.allows(tier));
    }
    assert!(!access::linked().unwrap().is_for_this_pairing());
    assert_eq!(access::linking_code().unwrap(), code);
    assert_eq!(super::super::Files::now().send.len(), 1);
    use crate::transfer::{Reply, Request, answer};
    fs::write(home().join("Outbox/example.txt"), "example").unwrap();
    policy::change_policy(&[Tier::Send], &[]).unwrap();
    let list = Request::List {
        receive: false,
        folder: ".".into(),
        roots_only: None,
    };
    let offer = Request::Offer {
        id: "22222222-2222-4222-8222-222222222222".into(),
        peer: "33333333-3333-4333-8333-333333333333".into(),
        folder: ".".into(),
        names: vec!["example.txt".into()],
        destination: ".".into(),
        legacy_receiver: None,
    };
    assert!(matches!(answer(list.clone()).await, Reply::Failed { .. }));
    assert!(matches!(answer(offer.clone()).await, Reply::Failed { .. }));
    super::super::apply(super::super::Choice::LinkAgain).unwrap();
    assert!(access::linked().unwrap().is_for_this_pairing());
    assert!(matches!(answer(list).await, Reply::Listed { .. }));
    assert!(matches!(answer(offer).await, Reply::Offered { .. }));
}

#[tokio::test]
async fn losing_the_new_hubs_reply_keeps_the_previous_job_pairing_permissions_and_folders() {
    if !isolated("losing_the_new_hubs_reply_keeps_the_previous_job_pairing_permissions_and_folders")
    {
        return;
    }
    let choices = set_up_previous("11111111-1111-4111-8111-111111111111");
    let before = private_folders::load().unwrap().paths();
    let (_, _, progress) = pair_with_reply(choices, false).await;
    assert_eq!(progress.last().unwrap()["step"], "unconfirmed");
    assert!(!home().join("calls").exists());
    assert_eq!(config::load_agent_config().unwrap().unwrap().token, "old");
    assert!(policy::load_policy().unwrap().allows(Tier::Send));
    assert_eq!(private_folders::load().unwrap().paths(), before);
}

#[tokio::test]
async fn approving_the_same_machine_at_the_same_hub_keeps_its_file_link() {
    if !isolated("approving_the_same_machine_at_the_same_hub_keeps_its_file_link") {
        return;
    }
    let choices = set_up_previous("00000000-0000-0000-0000-000000000000");
    let (result, _, _) = pair_at(choices, true, true).await;
    result.unwrap();
    assert!(
        crate::transfer::access::linked()
            .unwrap()
            .is_for_this_pairing()
    );
    assert!(policy::load_policy().unwrap().allows(Tier::Send));
}

#[tokio::test]
async fn the_update_lock_blocks_edits_and_removal_until_released() {
    if !isolated("the_update_lock_blocks_edits_and_removal_until_released") {
        return;
    }
    let lock = crate::update::settings_lock(true).unwrap();
    assert_eq!(defaults()["step"], "updating");
    assert!(
        installation::remove()
            .await
            .unwrap_err()
            .contains("updating")
    );
    assert!(super::super::apply(super::super::Choice::Visible(false)).is_err());
    assert!(!home().join("calls").exists());
    drop(lock);
    assert_eq!(defaults()["step"], "choose");
    super::super::apply(super::super::Choice::Visible(false)).unwrap();
}

#[tokio::test]
async fn a_machine_without_a_saved_code_keeps_its_folders_but_cannot_relink_automatically() {
    if !isolated("a_machine_without_a_saved_code_keeps_its_folders_but_cannot_relink_automatically")
    {
        return;
    }
    let choices = set_up_previous("11111111-1111-4111-8111-111111111111");
    let path = crate::transfer::access::file();
    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    data.as_object_mut().unwrap().remove("code");
    fs::write(path, data.to_string()).unwrap();
    connect(choices).await.0.unwrap();
    let files = super::super::Files::now();
    assert!(!files.linked && !files.has_code);
    assert_eq!(files.send.len(), 1);
    assert!(super::super::apply(super::super::Choice::LinkAgain).is_err());
    assert!(!policy::load_policy().unwrap().allows(Tier::Send));
}

#[tokio::test]
async fn restored_hub_with_the_same_id_disables_both_directions_and_uses_the_new_choices() {
    if !isolated("restored_hub_with_the_same_id_disables_both_directions_and_uses_the_new_choices")
    {
        return;
    }
    use crate::transfer::access;
    let mut choices = set_up_previous("00000000-0000-0000-0000-000000000000");
    policy::change_policy(&[Tier::Receive], &[Tier::Repositories]).unwrap();
    fs::create_dir_all(home().join("Projects")).unwrap();
    choices.repositories = true;
    let (result, request, _) = connect(choices).await;
    result.unwrap();
    assert!(
        request["suggestedRoots"]
            .as_array()
            .unwrap()
            .contains(&json!("~/Projects"))
    );
    assert!(access::linked().unwrap().is_for_this_pairing());
    assert!(access::allowed(Tier::Send).is_err());
    assert!(access::allowed(Tier::Receive).is_err());
    super::super::apply(super::super::Choice::Permission {
        tier: Tier::Send,
        allow: true,
    })
    .unwrap();
    assert!(access::allowed(Tier::Send).is_ok());
}

#[test]
fn opening_a_manual_installation_starts_the_agent_to_finish_a_staged_update() {
    if !isolated("opening_a_manual_installation_starts_the_agent_to_finish_a_staged_update") {
        return;
    }
    assert!(service::register_app("/bin".into()).is_ok());
    service::set_start_at_login(false).unwrap();
    fs::write(home().join("config/agent-update.json"),json!({"executable":"/old","inode":1,"previous":"1","version":"2","suffix":"0000000000000000","checksum":"unused","started":false}).to_string()).unwrap();
    assert_eq!(defaults()["step"], "updating");
    super::super::start_on_open();
    assert_eq!(
        fs::read_to_string(home().join("calls")).unwrap(),
        "bootstrap\nkickstart\n"
    );
}

#[tokio::test]
async fn a_failed_setup_save_before_or_after_approval_leaves_the_previous_job_and_permissions_alone()
 {
    if !isolated(
        "a_failed_setup_save_before_or_after_approval_leaves_the_previous_job_and_permissions_alone",
    ) {
        return;
    }
    let id = "11111111-1111-4111-8111-111111111111";
    let mut choices = set_up_previous(id);
    fs::create_dir(pending_path()).unwrap();
    let invite = URL_SAFE_NO_PAD.encode(
        json!({"agentUrl":"ws://127.0.0.1:1","code":"fixture","certificateFingerprint":null})
            .to_string(),
    );
    choices.code = Some(format!("ffp1_{invite}"));
    let (progress, _) = mpsc::channel();
    let (_confirm, confirmations) = channel::unbounded_channel();
    let (_cancel, cancelled) = oneshot::channel();
    let problem = Connection {
        progress,
        confirmations,
    }
    .run(choices, cancelled)
    .await
    .unwrap_err();
    assert!(problem.contains("save setup"));
    fs::rename(pending_path(), home().join("block-save")).unwrap();
    let (result, _, _) = connect(Choices {
        changing: Some(id.into()),
        ..Choices::default()
    })
    .await;
    assert!(result.unwrap_err().contains("save setup"));
    assert!(!home().join("calls").exists());
    assert_eq!(config::load_agent_config().unwrap().unwrap().token, "old");
    assert!(policy::load_policy().unwrap().allows(Tier::Send));
    assert_eq!(private_folders::load().unwrap().paths(), ["/Private"]);
}

#[tokio::test]
async fn a_failed_write_after_stopping_restarts_the_previous_agent() {
    if !isolated("a_failed_write_after_stopping_restarts_the_previous_agent") {
        return;
    }
    let choices = set_up_previous("00000000-0000-0000-0000-000000000000");
    fs::write(
        home().join("launchctl"),
        r#"#!/bin/sh
echo "$1" >> "$HOME/calls"
case "$1" in
 print) test ! -e "$HOME/stopped" || exit 113 ;;
 bootout) touch "$HOME/stopped"; chmod 500 "$FLEETFROG_CONFIG_DIR" ;;
 bootstrap) chmod 700 "$FLEETFROG_CONFIG_DIR" ;;
esac
"#,
    )
    .unwrap();
    let (result, _, _) = connect(choices).await;
    assert!(result.is_err());
    assert!(!needed());
    assert_eq!(config::load_agent_config().unwrap().unwrap().token, "old");
    assert!(
        fs::read_to_string(home().join("calls"))
            .unwrap()
            .ends_with("bootstrap\nkickstart\n")
    );
    assert_eq!(private_folders::load().unwrap().paths(), ["/Private"]);
}

fn missing_cli() {
    assert!(service::register_app("/custom/bin:/usr/bin:/bin".into()).is_ok());
    service::set_start_at_login(false).unwrap();
    let file = service::launch_agent().unwrap().path;
    let old = fs::read_to_string(&file).unwrap().replace(
        service::agent_executable().unwrap().to_str().unwrap(),
        home().join("missing").to_str().unwrap(),
    );
    fs::write(file, &old).unwrap();
    fs::write(home().join("loaded"), old).unwrap();
    fs::write(
        home().join("launchctl"),
        r#"#!/bin/sh
case "$1" in
    print) test -e "$HOME/loaded" || exit 113 ;;
    bootout) mv "$HOME/loaded" "$HOME/stopped" ;;
    bootstrap) test -e "$HOME/stopped" && test ! -e "$HOME/loaded" && cp "$3" "$HOME/replacement" ;;
    kickstart) test -e "$HOME/replacement" ;;
esac
"#,
    )
    .unwrap();
    assert!(!installation::legacy());
}

fn check_replacement() {
    let job = service::launch_agent().unwrap();
    assert!(!job.start_at_login);
    let definition = fs::read_to_string(home().join("replacement")).unwrap();
    assert_eq!(definition, fs::read_to_string(job.path).unwrap());
    assert!(definition.contains(service::agent_executable().unwrap().to_str().unwrap()));
    assert!(definition.contains("/custom/bin"));
    assert!(!super::super::needs_registration());
}

#[test]
fn register_replaces_a_missing_cli_after_stopping_its_running_job() {
    if !isolated("register_replaces_a_missing_cli_after_stopping_its_running_job") {
        return;
    }
    config::save_agent_config(&AgentConfig {
        agent_url: "wss://previous.example".into(),
        machine_id: "11111111-1111-4111-8111-111111111111".into(),
        token: "old".into(),
        certificate_pem: None,
    })
    .unwrap();
    missing_cli();
    assert!(!needed());
    assert!(super::super::needs_registration());
    assert!(super::super::start(false).is_err());
    assert!(home().join("loaded").exists());
    super::super::start(true).unwrap();
    check_replacement();
    assert_eq!(config::load_agent_config().unwrap().unwrap().token, "old");
}

#[tokio::test]
async fn an_unpaired_mac_with_a_missing_cli_finishes_setup() {
    if !isolated("an_unpaired_mac_with_a_missing_cli_finishes_setup") {
        return;
    }
    missing_cli();
    assert!(needed());
    assert_eq!(defaults()["step"], "choose");
    connect(Choices::default()).await.0.unwrap();
    check_replacement();
    assert_eq!(
        config::load_agent_config().unwrap().unwrap().token,
        "fixture"
    );
}
