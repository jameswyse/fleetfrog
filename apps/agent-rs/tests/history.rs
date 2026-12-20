use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    os::{fd::FromRawFd, unix::fs::symlink},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::AsyncWriteExt,
    net::{TcpListener, TcpStream},
    process::Command,
    time::timeout,
};
use tokio_tungstenite::{WebSocketStream, accept_async, tungstenite::Message};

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

async fn reply(
    ws: &mut WebSocketStream<TcpStream>,
    tag: &str,
    value: Value,
    before_reply: impl FnOnce(),
) -> Value {
    let msg = ws.next().await.unwrap().unwrap();
    let request: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
    assert_eq!(request["tag"], tag);
    before_reply();
    let response =
        json!({"_tag":"Exit","requestId":request["id"],"exit":{"_tag":"Success","value":value}});
    ws.send(Message::text(response.to_string())).await.unwrap();
    request["payload"].clone()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Case {
    Preview,
    Redirect,
    NewExclusion,
    ExclusionDuringScan,
    ChangedDuplicate,
    Append,
    ChangedDirectory,
}

#[tokio::test]
async fn only_a_confirmed_import_with_unchanged_folders_starts_uploading() {
    use Case::*;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let home = std::env::temp_dir().join(format!(
        "fleetfrog-history-{}-{}",
        std::process::id(),
        addr.port()
    ));
    fs::create_dir(&home).unwrap();
    let folder = home.join("orchard");
    let api = folder.join("api");
    let excluded = folder.join("design");
    let alias = home.join("alias");
    fs::create_dir_all(folder.join("backend")).unwrap();
    fs::create_dir(&excluded).unwrap();
    symlink(folder.join("backend"), &api).unwrap();
    symlink(folder.join("backend"), &alias).unwrap();
    fs::create_dir(home.join("sessions")).unwrap();
    let session =
        include_str!("fixtures/codex.jsonl").replace("/orchard/api", api.to_str().unwrap());
    fs::write(home.join("sessions/session.jsonl"), &session).unwrap();
    let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    fs::write(
        home.join("agent.json"),
        json!({"agentUrl":format!("ws://{addr}/agent"),"machineId":id,"token":"fixture-only"})
            .to_string(),
    )
    .unwrap();
    let archive = home.join("archived_sessions/session.jsonl");
    fs::create_dir(home.join("archived_sessions")).unwrap();
    for case in [
        Preview,
        Redirect,
        NewExclusion,
        ExclusionDuringScan,
        ChangedDuplicate,
        Append,
        ChangedDirectory,
    ] {
        fs::write(&archive, &session).unwrap();
        let operation = if case == Preview { "preview" } else { "import" };
        let confirmed = !matches!(case, Preview | Redirect);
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
            let mut conflicts = vec![home.join("unrelated"), excluded.clone()];
            let lookups = match case {
                Preview | Redirect => 1,
                NewExclusion | ChangedDuplicate | ChangedDirectory => 2,
                ExclusionDuringScan | Append => 3,
            };
            for round in 0..lookups {
                if matches!((round, case), (1, NewExclusion) | (2, ExclusionDuringScan)) {
                    conflicts.push(alias.clone());
                }
                let value = json!({"account":"test","owner":"one","project":"fruit","folder":folder,"conflicts":conflicts});
                let request = reply(&mut ws, "HistorySource", value, || {
                    if round == 1 && case == ChangedDuplicate {
                        let turn = json!({"type":"turn_context","payload":{"cwd":excluded}});
                        fs::write(&archive, format!("{session}{turn}\n")).unwrap();
                    }
                    if round == 1 && case == Append {
                        let mut file = fs::OpenOptions::new()
                            .append(true)
                            .open(home.join("sessions/session.jsonl"))
                            .unwrap();
                        writeln!(
                            file,
                            "{}",
                            json!({"type":"turn_context","payload":{"cwd":api}})
                        )
                        .unwrap();
                    }
                    if round == 1 && case == ChangedDirectory {
                        let next = home.join("next");
                        symlink(&excluded, &next).unwrap();
                        fs::rename(next, &api).unwrap();
                    }
                })
                .await;
                assert_eq!(request, json!({"source":id}));
            }
            if case == Append {
                let position = json!({"_tag":"Position","position":{"pieces":0,"chain":""}});
                let key = reply(&mut ws, "HistoryPosition", position, || {}).await;
                assert_eq!(key, json!({"version":2,"source":id,"session":id}));
                let batch = reply(&mut ws, "HistoryBatch", json!({"_tag":"Held"}), || {}).await;
                assert_eq!(batch["version"], 2);
                assert_eq!(batch["source"], id);
                assert_eq!(batch["session"], id);
                assert_eq!(batch["target"], session.lines().count());
                assert_eq!(
                    batch["pieces"].as_array().unwrap().len(),
                    session.lines().count()
                );
            }
            assert!(ws.next().await.unwrap().unwrap().is_close(), "{case:?}");
        };
        let (_, result) = timeout(Duration::from_secs(8), async {
            tokio::join!(hub, child.wait_with_output())
        })
        .await
        .unwrap();
        let result = result.unwrap();
        assert_eq!(
            result.status.success(),
            matches!(case, Preview | Append),
            "{result:?}"
        );
        if case == Append {
            continue;
        }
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
