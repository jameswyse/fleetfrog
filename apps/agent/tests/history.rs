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
    parents: &mut Vec<(String, String)>,
    tag: &str,
    value: Value,
    before_reply: impl FnOnce(),
) -> Value {
    let msg = ws.next().await.unwrap().unwrap();
    let request: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
    assert_eq!(request["tag"], tag);
    assert_eq!(request["sampled"], true);
    let id = |key: &str, len| {
        let value = request[key].as_str().unwrap();
        assert_eq!(value.len(), len);
        assert!(
            value
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        );
        assert!(value.bytes().any(|b| b != b'0'));
        value.to_owned()
    };
    parents.push((id("traceId", 32), id("spanId", 16)));
    before_reply();
    let response =
        json!({"_tag":"Exit","requestId":request["id"],"exit":{"_tag":"Success","value":value}});
    ws.send(Message::text(response.to_string())).await.unwrap();
    request["payload"].clone()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Case {
    ClaudePreview,
    ClaudeImport,
    ToolChanged,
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
    let claude = home.join("claude/projects/fruit");
    fs::create_dir_all(&claude).unwrap();
    let transcript =
        include_str!("fixtures/claude-code.jsonl").replace("/orchard/api", api.to_str().unwrap());
    let delta = json!({
        "type":"assistant","sessionId":id,"cwd":api,"requestId":"req_1",
        "message":{"role":"assistant","id":"msg_1","content":[
            {"type":"tool_use","name":"Read","id":"image_call","input":{"file_path":"fruit.png"}}
        ],"usage":{"output_tokens":9}}
    });
    let mut invalid = delta.clone();
    invalid["message"]["content"] = json!("Malformed counter");
    invalid["message"]["usage"] = json!({
        "input_tokens":8,"cache_creation_input_tokens":-1,"output_tokens":11
    });
    let attachment = json!({
        "type":"user","sessionId":id,"cwd":api,
        "message":{"role":"user","content":[{
            "type":"tool_result","tool_use_id":"image_call",
            "content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"b21pdCBzY3JlZW5zaG90"}}]
        },{"type":"tool_result","tool_use_id":"tool_a","content":[null]},{
            "type":"tool_result","tool_use_id":"tool_a","content":[{"type":"image","source":{}}]
        }]}
    });
    fs::write(
        claude.join(format!("{id}.jsonl")),
        format!("{transcript}{delta}\n{attachment}\n{invalid}\n"),
    )
    .unwrap();
    let archive = home.join("archived_sessions/session.jsonl");
    fs::create_dir(home.join("archived_sessions")).unwrap();
    let mut traces = std::collections::HashSet::new();
    for case in [
        ClaudePreview,
        ClaudeImport,
        ToolChanged,
        Preview,
        Redirect,
        NewExclusion,
        ExclusionDuringScan,
        ChangedDuplicate,
        Append,
        ChangedDirectory,
    ] {
        fs::write(&archive, &session).unwrap();
        let preview = matches!(case, Preview | ClaudePreview);
        let operation = if preview { "preview" } else { "import" };
        let confirmed = !preview && case != Redirect;
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_fleetfrog"));
        let input = confirmed.then(terminal);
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
            .env("CLAUDE_CONFIG_DIR", home.join("claude"))
            .args(["history", operation, id])
            .kill_on_drop(true)
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        drop(cmd);
        if let Some((mut master, _)) = input {
            master.write_all(b"import\n").unwrap();
            tokio::task::spawn_blocking(move || {
                let _ = std::io::copy(&mut master, &mut std::io::sink());
            });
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
            let mut parents = Vec::new();
            let mut conflicts = vec![home.join("unrelated"), excluded.clone()];
            let lookups = match case {
                ClaudePreview | Preview | Redirect => 1,
                ToolChanged | NewExclusion | ChangedDuplicate | ChangedDirectory => 2,
                ClaudeImport | ExclusionDuringScan | Append => 3,
            };
            for round in 0..lookups {
                if matches!((round, case), (1, NewExclusion) | (2, ExclusionDuringScan)) {
                    conflicts.push(alias.clone());
                }
                let mut value = json!({"tool":"codex","account":"test","owner":"one","project":"fruit","folder":folder,"conflicts":conflicts});
                if matches!(case, ClaudePreview | ClaudeImport)
                    || (case == ToolChanged && round == 0)
                {
                    value["tool"] = json!("claude-code");
                }
                let request = reply(&mut ws, &mut parents, "HistorySource", value, || {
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
                assert_eq!(request, json!({"source":id,"version":3}));
            }
            if case == ClaudeImport {
                let position = json!({"_tag":"Position","position":{"pieces":0,"chain":""}});
                let key = reply(&mut ws, &mut parents, "HistoryPosition", position, || {}).await;
                assert_eq!(
                    key,
                    json!({"version":3,"source":id,"session":id,"tool":"claude-code"})
                );
                let batch = reply(
                    &mut ws,
                    &mut parents,
                    "HistoryBatch",
                    json!({"_tag":"Held"}),
                    || {},
                )
                .await;
                for field in ["tool", "version", "source", "session"] {
                    assert_eq!(batch[field], key[field]);
                }
                let text = batch["pieces"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|s| s.as_str().unwrap())
                    .collect::<String>();
                assert!(text.contains("Find the missing mango.") && text.contains("Mango row 42"));
                assert!(
                    !text.contains("synthetic_marker")
                        && !text.contains("omit ")
                        && !text.contains("b21pdCBzY3JlZW5zaG90")
                        && !text.contains("failing revision")
                );
                let events: Vec<Value> = text
                    .lines()
                    .map(|line| serde_json::from_str(line).unwrap())
                    .collect();
                assert_eq!(batch["target"], events.len());
                assert_eq!(events[0]["kind"], "session");
                assert_eq!(events[0]["body"], api.to_str().unwrap());
                let calls: Vec<_> = events
                    .iter()
                    .filter(|row| row["call"] == "tool_a")
                    .map(|row| row["kind"].as_str().unwrap())
                    .collect();
                assert_eq!(calls, ["call", "result"]);
                let images: Vec<_> = events
                    .iter()
                    .filter(|row| row["call"] == "image_call")
                    .collect();
                assert_eq!(images.len(), 2);
                assert_eq!(images[0]["kind"], "call");
                assert_eq!(images[1]["kind"], "result");
                assert_eq!(images[1]["body"], "[omitted]");
                let usage: Vec<_> = events.iter().filter(|row| row["kind"] == "usage").collect();
                assert_eq!(usage.len(), 6);
                assert_eq!(
                    usage[5]["claude"],
                    json!({
                        "message":"msg_1","uncached":null,"cached":null,"cacheWrite":null,"output":null,"reasoning":null
                    })
                );
                assert_eq!(
                    usage[4]["claude"],
                    json!({
                        "message":"msg_1","uncached":null,"cached":null,"cacheWrite":null,"output":9,"reasoning":null
                    })
                );
                assert_eq!(
                    usage[0]["claude"],
                    json!({
                        "message":"msg_1","uncached":10,"cached":6,"cacheWrite":2,"output":1,"reasoning":null
                    })
                );
                assert_eq!(
                    usage[1]["claude"],
                    json!({
                        "message":"msg_1","advisor":1,"uncached":3,"cached":0,"cacheWrite":null,"output":2,"reasoning":0
                    })
                );
                assert_eq!(usage[1]["model"], "heron");
                assert_eq!(
                    usage[2]["claude"],
                    json!({
                        "message":"msg_1","uncached":8,"cached":8,"cacheWrite":4,"output":5,"reasoning":2
                    })
                );
            }
            if case == Append {
                let position = json!({"_tag":"Position","position":{"pieces":0,"chain":""}});
                let key = reply(&mut ws, &mut parents, "HistoryPosition", position, || {}).await;
                assert_eq!(key, json!({"version":2,"source":id,"session":id}));
                let batch = reply(
                    &mut ws,
                    &mut parents,
                    "HistoryBatch",
                    json!({"_tag":"Held"}),
                    || {},
                )
                .await;
                assert_eq!(batch["version"], 2);
                assert_eq!(batch["source"], id);
                assert_eq!(batch["session"], id);
                assert_eq!(batch["target"], session.lines().count());
                assert_eq!(
                    batch["pieces"].as_array().unwrap().len(),
                    session.lines().count()
                );
            }
            let first = parents.first().unwrap();
            assert!(parents.iter().all(|parent| parent == first));
            assert!(traces.insert(first.0.clone()));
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
            matches!(case, Preview | Append | ClaudePreview | ClaudeImport),
            "{result:?}"
        );
        if matches!(case, Append | ClaudeImport) {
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
        if case == ClaudePreview {
            assert!(output.contains("Claude Code") && !output.contains("Codex"));
            assert!(!output.contains("mango"));
        }
        assert!(!output.contains("synthetic_marker"));
        assert!(!output.contains("/unrelated"));
    }
    fs::remove_dir_all(home).unwrap();
}
