use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{fs, io::Write, os::fd::FromRawFd, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, net::TcpListener, process::Command, time::timeout};
use tokio_tungstenite::{accept_async, tungstenite::Message};

fn terminal() -> (fs::File, fs::File) {
    let (mut master, mut slave) = (-1, -1);
    unsafe {
        let null = std::ptr::null_mut();
        assert_eq!(
            libc::openpty(
                &mut master,
                &mut slave,
                null,
                std::ptr::null_mut(),
                std::ptr::null_mut()
            ),
            0
        );
        (fs::File::from_raw_fd(master), fs::File::from_raw_fd(slave))
    }
}

#[tokio::test]
async fn preview_redirected_input_and_changed_exclusions_never_upload_history() {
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
    for (operation, confirmed) in [("preview", false), ("import", false), ("import", true)] {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_fleetfrog"));
        let mut input = confirmed.then(terminal);
        if let Some((_, slave)) = &input {
            cmd.stdin(slave.try_clone().unwrap())
                .stdout(slave.try_clone().unwrap());
        } else {
            cmd.stdin(Stdio::piped()).stdout(Stdio::piped());
        }
        let mut child = cmd
            .env_clear()
            .env("HOME", &home)
            .env("FLEETFROG_INSTANCE", "dev")
            .env("FLEETFROG_CONFIG_DIR", &home)
            .env("CODEX_HOME", &home)
            .args(["history", operation, id])
            .kill_on_drop(true)
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        if let Some((master, _)) = &mut input {
            master.write_all(b"import\n").unwrap();
        } else {
            child
                .stdin
                .take()
                .unwrap()
                .write_all(b"import\n")
                .await
                .unwrap();
        }
        let hub = async {
            let (socket, _) = listener.accept().await.unwrap();
            let mut ws = accept_async(socket).await.unwrap();
            for round in 0..=usize::from(confirmed) {
                let conflicts = if round == 0 {
                    vec!["/unrelated"]
                } else {
                    vec!["/unrelated", "/orchard/api"]
                };
                let msg = ws.next().await.unwrap().unwrap();
                let request: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
                assert_eq!(request["tag"], "HistorySource");
                assert_eq!(request["payload"], json!({"source":id}));
                let value = json!({"account":"test","owner":"one","project":"fruit","folder":"/orchard","conflicts":conflicts});
                let reply = json!({"_tag":"Exit","requestId":request["id"],"exit":{"_tag":"Success","value":value}});
                ws.send(Message::text(reply.to_string())).await.unwrap();
            }
            assert!(ws.next().await.unwrap().unwrap().is_close());
        };
        let (_, result) = timeout(Duration::from_secs(8), async {
            tokio::join!(hub, child.wait_with_output())
        })
        .await
        .unwrap();
        let result = result.unwrap();
        assert_eq!(
            result.status.success(),
            operation == "preview",
            "{result:?}"
        );
        if confirmed {
            assert!(
                String::from_utf8_lossy(&result.stderr).contains("source changed"),
                "{result:?}"
            );
            continue;
        }
        let output = String::from_utf8(result.stdout).unwrap();
        assert!(output.contains("Active sessions: 1"), "{output}");
        assert!(!output.contains("synthetic_marker"));
        assert!(!output.contains("/unrelated"));
    }
    fs::remove_dir_all(home).unwrap();
}
