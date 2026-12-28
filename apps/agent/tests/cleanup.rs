use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{fs, process::Command, time::Duration};
use tokio::{net::TcpListener, time::timeout};
use tokio_tungstenite::{accept_async, tungstenite::Message};

#[tokio::test]
async fn cancelling_a_purge_after_git_removes_the_ref_still_refreshes_before_finished() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let home = std::env::temp_dir().join(format!(
        "fleetfrog-cancel-{}-{}",
        std::process::id(),
        addr.port()
    ));
    fs::create_dir(&home).unwrap();
    let home = home.canonicalize().unwrap();
    let repo = home.join("repo");
    let deleted = "refs/fleetfrog/deleted/123/topic";
    let git = |args: &[&str]| {
        assert!(
            Command::new("git")
                .current_dir(&home)
                .args(args)
                .status()
                .unwrap()
                .success()
        )
    };
    git(&["init", "-q", "-b", "main", "repo"]);
    git(&[
        "-C",
        "repo",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "initial",
    ]);
    git(&["-C", "repo", "update-ref", deleted, "HEAD"]);
    let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    fs::write(
        home.join("agent.json"),
        json!({"agentUrl":format!("ws://{addr}/agent"),"machineId":id,"token":"fixture-only"})
            .to_string(),
    )
    .unwrap();
    fs::write(home.join("menu-bar.json"), r#"{"visible":false}"#).unwrap();
    let mut agent = tokio::process::Command::new(env!("CARGO_BIN_EXE_fleetfrog"))
        .args(["agent", "run"])
        .env("HOME", &home)
        .env("XDG_STATE_HOME", &home)
        .env("FLEETFROG_CONFIG_DIR", &home)
        .env("GH_CONFIG_DIR", &home)
        .env_remove("GH_TOKEN")
        .env_remove("GITHUB_TOKEN")
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let exercise = async {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut ws = accept_async(tcp).await.unwrap();
        let mut stream = Value::Null;
        let mut discovery = Value::Null;
        let mut refreshed = false;
        let exit = |id: &Value| {
            Message::text(
                json!({"_tag":"Exit","requestId":id,"exit":{"_tag":"Success"}}).to_string(),
            )
        };
        let commands = |stream: &Value, values: Value| {
            Message::text(json!({"_tag":"Chunk","requestId":stream,"values":values}).to_string())
        };
        while let Some(Ok(Message::Text(text))) = ws.next().await {
            let msg: Value = serde_json::from_str(&text).unwrap();
            let request = &msg["id"];
            let payload = &msg["payload"];
            let report = &payload["report"];
            let update = &payload["update"];
            match msg["tag"].as_str() {
                None => continue,
                Some("Connect") => {
                    stream = request.clone();
                    let configure = json!({
                        "_tag": "Configure",
                        "discoveryRoots": [repo],
                        "collectSessions": [],
                        "archiveFolder": null,
                        "schedule": {"statusSeconds":600,"discoverySeconds":600,"githubSeconds":600}
                    });
                    ws.send(commands(&stream, json!([configure])))
                        .await
                        .unwrap();
                    continue;
                }
                Some("Report") if report["_tag"] == "Discovery" => {
                    assert_eq!(
                        report["checkouts"][0]["status"]["git"]["deletedBranches"]["total"],
                        1
                    );
                    discovery = request.clone();
                    let target = json!({"_tag":"Branch","path":repo,"ref":deleted});
                    let purge = json!({"_tag":"Purge","target":target});
                    let run = json!({"_tag":"RunAction","runId":id,"request":purge});
                    ws.send(commands(&stream, json!([run]))).await.unwrap();
                    continue;
                }
                Some("ReportAction") if update["_tag"] == "Started" => {
                    ws.send(exit(request)).await.unwrap();
                    while repo.join(".git").join(deleted).exists() {
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                    let cancel = json!({"_tag":"CancelAction","runId":id});
                    let barrier =
                        json!({"_tag":"Inspect","requestId":id,"path":"/unlisted","worktree":null});
                    ws.send(commands(&stream, json!([cancel, barrier])))
                        .await
                        .unwrap();
                    continue;
                }
                Some("ReportInspection") => ws.send(exit(&discovery)).await.unwrap(),
                Some("Report") if report["_tag"] == "Status" => {
                    refreshed =
                        report["changed"][0]["status"]["git"]["deletedBranches"]["total"] == 0;
                }
                Some("ReportAction") if update["_tag"] == "Finished" => {
                    return (refreshed, update["outcome"]["result"]["_tag"].clone());
                }
                _ => {}
            }
            ws.send(exit(request)).await.unwrap();
        }
        panic!("agent disconnected");
    };
    let result = timeout(Duration::from_secs(20), exercise).await;
    agent.kill().await.unwrap();
    fs::remove_dir_all(home).unwrap();
    assert_eq!(result.unwrap(), (true, json!("Purged")));
}
