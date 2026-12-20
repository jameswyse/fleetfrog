use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{fs, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, net::TcpListener, process::Command, time::timeout};
use tokio_tungstenite::{accept_async, tungstenite::Message};

#[tokio::test]
async fn preview_and_redirected_confirmation_send_only_the_source_id() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let home = std::env::temp_dir().join(format!(
        "fleetfrog-history-{}-{}",
        std::process::id(),
        addr.port()
    ));
    fs::create_dir(&home).unwrap();
    fs::create_dir(home.join("sessions")).unwrap();
    fs::write(
        home.join("sessions/session.jsonl"),
        include_bytes!("fixtures/codex.jsonl"),
    )
    .unwrap();
    let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    fs::write(
        home.join("agent.json"),
        json!({"agentUrl":format!("ws://{addr}/agent"),"machineId":id,"token":"fixture-only"})
            .to_string(),
    )
    .unwrap();
    for (args, success) in [
        (["history", "preview", id], true),
        (["history", "import", id], false),
    ] {
        let mut child = Command::new(env!("CARGO_BIN_EXE_fleetfrog"))
            .env_clear()
            .env("HOME", &home)
            .env("FLEETFROG_INSTANCE", "dev")
            .env("FLEETFROG_CONFIG_DIR", &home)
            .env("CODEX_HOME", &home)
            .args(args)
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"import\n")
            .await
            .unwrap();
        let hub = async {
            let (socket, _) = listener.accept().await.unwrap();
            let mut ws = accept_async(socket).await.unwrap();
            let msg = ws.next().await.unwrap().unwrap();
            let request: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
            assert_eq!(request["tag"], "HistorySource");
            assert_eq!(request["payload"], json!({"source":id}));
            let value = json!({"account":"test","owner":"one","project":"fruit","folder":"/orchard","conflicts":[]});
            let reply = json!({"_tag":"Exit","requestId":request["id"],"exit":{"_tag":"Success","value":value}});
            ws.send(Message::text(reply.to_string())).await.unwrap();
            assert!(ws.next().await.unwrap().unwrap().is_close());
        };
        let (_, result) = timeout(Duration::from_secs(8), async {
            tokio::join!(hub, child.wait_with_output())
        })
        .await
        .unwrap();
        let result = result.unwrap();
        assert_eq!(result.status.success(), success, "{result:?}");
        let output = String::from_utf8(result.stdout).unwrap();
        assert!(output.contains("Active sessions: 1"), "{output}");
        assert!(!output.contains("synthetic_marker"));
    }
    fs::remove_dir_all(home).unwrap();
}
