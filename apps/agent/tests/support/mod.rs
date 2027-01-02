use aws_lc_rs::digest::{SHA256, digest};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, Command};
use tokio::sync::watch;
use tokio_tungstenite::{accept_async, tungstenite::Message};

const MACHINE: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

#[derive(Clone, Default)]
pub struct Stored {
    pub text: String,
    pub origin: Value,
    pub pieces: u64,
    pub chain: String,
    pub target: u64,
    pub activity: Activity,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Activity {
    pub position: Value,
    pub rows: Vec<Value>,
}

impl Default for Activity {
    fn default() -> Self {
        Self {
            position: json!({"reader":0,"events":0,"rows":0,"chain":""}),
            rows: Vec::new(),
        }
    }
}

impl Stored {
    pub fn events(&self) -> Vec<Value> {
        self.text
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    pub fn is_complete(&self) -> bool {
        self.text.ends_with('\n') && self.events().len() as u64 == self.target
    }

    pub fn position(&self) -> Value {
        json!({"pieces": self.pieces, "chain": self.chain})
    }

    pub fn push(&mut self, piece: &str) {
        self.text.push_str(piece);
        self.pieces += 1;
        self.chain = digest(&SHA256, format!("{}{piece}", self.chain).as_bytes())
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
    }
}

pub enum Answer {
    Reply(Value),
    Silence,
    Drop,
}

#[derive(Default)]
pub struct State {
    pub stored: HashMap<String, Stored>,
    pub held: Vec<String>,
    pub batches: Vec<Value>,
    pub requests: Vec<String>,
    pub update_failures: Vec<Value>,
    pub target_version: Option<&'static str>,
    pub reports: Vec<Value>,
    pub inspections: Vec<Value>,
    pub disk_use: Vec<Value>,
    pub outcomes: Vec<Value>,
    pub unanswered_report: Option<String>,
    pub limits: Option<Value>,
    pub limits_answers: VecDeque<Answer>,
    pub counts: Value,
    pub positions_answers: VecDeque<Answer>,
    pub batch_answers: VecDeque<Option<Answer>>,
    pub takes_activity: bool,
    pub event_version: Option<u32>,
    pub activity: Vec<Value>,
    pub activity_answers: VecDeque<Option<Answer>>,
    pub connections: usize,
    pub bytes_per_second: Option<u64>,
    pub bytes_received: usize,
    pub configuration: Value,
    pub t3_reports: Vec<Value>,
    pub coding_agents: Vec<Value>,
    pub titles: Vec<Value>,
    pub awaited: Vec<Value>,
    pub missing: Vec<Value>,
    pub usage_reports: Vec<Value>,
    pub advertised: Vec<Value>,
    pub t3_threads: VecDeque<Value>,
    pub t3_projects: Vec<Value>,
    pub received: Vec<String>,
}

pub fn key(tool: &str, session: &str, subagent: Option<&str>) -> String {
    format!("{tool}/{session}/{}", subagent.unwrap_or(""))
}

fn payload_key(tool: &Value, recording: &Value) -> String {
    key(
        tool.as_str().unwrap(),
        recording["session"].as_str().unwrap(),
        recording["subagent"].as_str(),
    )
}

impl State {
    fn decompressed_message_limit(&self) -> Option<usize> {
        self.configuration["decompressedMessageLimit"]
            .as_u64()
            .map(|limit| limit as usize)
    }

    fn most_bytes(&self) -> usize {
        match self.decompressed_message_limit() {
            Some(_) => 1024 * 1024,
            None => 240 * 1024,
        }
    }

    fn read(&mut self, frame: Message) -> Option<String> {
        self.bytes_received += frame.len();

        match frame {
            Message::Text(text) => Some(text.to_string()),
            Message::Binary(compressed) => {
                let limit = self
                    .decompressed_message_limit()
                    .expect("only a hub that asks for compressed messages gets them");
                let text = zstd::bulk::decompress(&compressed, limit).unwrap();

                Some(String::from_utf8(text).unwrap())
            }
            _ => None,
        }
    }

    fn positions(&mut self, payload: &Value) -> Answer {
        assert_eq!(payload["version"], 4);
        if let Some(answer) = self.positions_answers.pop_front() {
            return answer;
        }
        let sessions = payload["sessions"].as_array().unwrap();
        assert!((1..=256).contains(&sessions.len()));
        let positions: Vec<Value> = sessions
            .iter()
            .map(|recording| {
                let key = payload_key(&payload["tool"], recording);
                if self.held.contains(&key) {
                    return Value::Null;
                }
                self.stored
                    .get(&key)
                    .map_or(json!({"pieces":0,"chain":""}), Stored::position)
            })
            .collect();
        let mut reply = json!({"_tag":"Positions","positions":positions});
        if let Some(version) = self.event_version {
            reply["events"] = json!(version);
        }
        if self.takes_activity {
            reply["activity"] = sessions
                .iter()
                .map(|recording| {
                    let key = payload_key(&payload["tool"], recording);
                    let stored = self.stored.get(&key).cloned().unwrap_or_default();
                    (!self.held.contains(&key)).then_some(stored.activity.position)
                })
                .collect();
        }
        Answer::Reply(reply)
    }

    fn save_activity(&mut self, request: &Value) -> Answer {
        assert!(self.takes_activity);
        assert!(request.to_string().len() <= self.most_bytes());
        self.activity.push(request.clone());
        if let Some(Some(answer)) = self.activity_answers.pop_front() {
            return answer;
        }
        let stored = self
            .stored
            .entry(payload_key(&request["tool"], request))
            .or_default();
        if stored.position() != request["transcript"] {
            return Answer::Reply(json!({"_tag":"Held"}));
        }
        let (from, to) = (&request["from"], &request["to"]);
        let rows = request["rows"].as_array().unwrap();
        assert_eq!(
            to["rows"].as_u64().unwrap() - from["rows"].as_u64().unwrap(),
            rows.len() as u64
        );
        let starts_again = from["rows"] == 0;
        if starts_again {
            stored.activity = Activity::default();
        }
        if starts_again || stored.activity.position == *from {
            stored.activity.rows.extend(rows.iter().cloned());
            stored.activity.position = to.clone();
        }
        Answer::Reply(json!({"_tag":"Position","position":stored.activity.position}))
    }

    fn append(&mut self, batch: &Value) -> Answer {
        let most_pieces = match self.decompressed_message_limit() {
            Some(_) => 2048,
            None => 64,
        };
        assert!(batch.to_string().len() <= self.most_bytes());
        self.batches.push(batch.clone());
        if let Some(Some(answer)) = self.batch_answers.pop_front() {
            return answer;
        }
        let held = || Answer::Reply(json!({"_tag":"Held"}));
        let key = payload_key(&batch["tool"], batch);
        let stored = self.stored.entry(key).or_default();
        let target = batch["target"].as_u64().unwrap();
        let start = if batch["_tag"] == "Start" {
            if target < stored.text.lines().count() as u64 {
                return held();
            }
            *stored = Stored {
                origin: batch["origin"].clone(),
                ..Stored::default()
            };
            stored.position()
        } else {
            batch["position"].clone()
        };
        if stored.position() != start {
            return held();
        }
        let pieces = batch["pieces"].as_array().unwrap();
        assert!((1..=most_pieces).contains(&pieces.len()));
        for piece in pieces {
            let piece = piece.as_str().unwrap();
            assert!((1..=4096).contains(&piece.len()));
            assert!(!piece[..piece.len() - 1].contains('\n'));
            stored.push(piece);
        }
        stored.target = target;
        let complete = &stored.text[..stored.text.rfind('\n').map_or(0, |end| end + 1)];
        for (index, line) in complete.lines().enumerate() {
            let event: Value = serde_json::from_str(line).unwrap();
            assert_eq!(event["kind"] == "session", index == 0);
        }
        assert!(complete.lines().count() as u64 <= target);
        Answer::Reply(json!({"_tag":"Position","position":stored.position()}))
    }

    fn answer(&mut self, request: &Value) -> Answer {
        let tag = request["tag"].as_str().unwrap();
        let payload = &request["payload"];
        self.requests.push(tag.to_string());
        match tag {
            "ReportUpdateFailure" => {
                self.update_failures.push(payload.clone());
                Answer::Reply(Value::Null)
            }
            "TargetVersion" => Answer::Reply(json!({"version": self.target_version})),
            "HistoryPositions" => self.positions(payload),
            "HistoryBatch" => self.append(payload),
            "HistoryActivity" => self.save_activity(payload),
            "ReportAction" if payload["update"]["_tag"] == "Finished" => {
                self.outcomes.push(payload["update"]["outcome"].clone());
                Answer::Reply(Value::Null)
            }
            "ReportDiskUse" => {
                self.disk_use.push(payload["result"].clone());
                Answer::Reply(Value::Null)
            }
            "ReportInspection" => {
                self.inspections.push(payload["result"].clone());
                Answer::Reply(Value::Null)
            }
            "Report" => {
                let report = &payload["report"];

                self.reports.push(report.clone());

                match self
                    .unanswered_report
                    .take_if(|text| report.to_string().contains(text.as_str()))
                {
                    Some(_) => Answer::Silence,
                    None => Answer::Reply(Value::Null),
                }
            }
            "ReportLimits" => {
                self.limits = Some(payload.clone());
                self.limits_answers
                    .pop_front()
                    .unwrap_or(Answer::Reply(Value::Null))
            }
            "ReportSessions" => {
                self.counts = payload["counts"].clone();
                Answer::Reply(Value::Null)
            }
            "ReportSessionTitles" => {
                self.titles.push(payload.clone());
                Answer::Reply(Value::Null)
            }
            "ReportMissingSessions" => {
                self.missing.push(payload.clone());
                Answer::Reply(json!({"awaited": self.awaited}))
            }
            "ReportT3Code" => {
                self.t3_reports.push(payload.clone());
                Answer::Reply(match self.t3_threads.pop_front() {
                    Some(thread) => thread,
                    None => json!({"_tag": "Wait", "seconds": 600}),
                })
            }
            "ReportT3Projects" => {
                self.t3_projects.push(payload["reply"].clone());
                Answer::Reply(Value::Null)
            }
            "ReportCodingAgents" => {
                self.coding_agents.push(payload.clone());
                Answer::Reply(Value::Null)
            }
            "Advertise" => {
                self.advertised.push(payload["capabilities"].clone());
                Answer::Reply(Value::Null)
            }
            "ReadMenuBar" => {
                Answer::Reply(json!({"dashboard": "http://127.0.0.1:7420", "limits": []}))
            }
            "ReportUsage" => {
                self.usage_reports.push(payload.clone());
                Answer::Reply(Value::Null)
            }
            _ => Answer::Reply(Value::Null),
        }
    }
}

enum Sending {
    Configuration,
    ConfigurationAfterTurningCollectionOff,
    Commands(Vec<Value>),
}

pub struct World {
    home: PathBuf,
    state: Arc<Mutex<State>>,
    changed: watch::Sender<()>,
    sending: watch::Sender<Sending>,
    agent: Option<Child>,
}

impl World {
    pub async fn new() -> World {
        Self::new_in(&std::env::temp_dir()).await
    }

    pub async fn new_in(parent: &Path) -> World {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let home = parent.join(format!(
            "fleetfrog-sessions-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir(&home).unwrap();
        fs::create_dir(home.join("config")).unwrap();
        let home = home.canonicalize().unwrap();
        fs::write(home.join("gitconfig"), "[maintenance]\nauto = false\n").unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        fs::write(
            home.join("config/agent.json"),
            json!({
                "agentUrl": format!("ws://{}/", listener.local_addr().unwrap()),
                "machineId": MACHINE,
                "token": "fixture-only"
            })
            .to_string(),
        )
        .unwrap();
        fs::write(home.join("config/menu-bar.json"), r#"{"visible":false}"#).unwrap();
        let world = World {
            home,
            state: Arc::default(),
            changed: watch::channel(()).0,
            sending: watch::channel(Sending::Configuration).0,
            agent: None,
        };
        world.collect(&["codex", "claude-code"]);
        let state = world.state.clone();
        let changed = world.changed.clone();
        let sending = world.sending.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                serve(socket, &state, &changed, sending.subscribe()).await;
            }
        });
        world
    }

    pub fn path(&self, relative: &str) -> PathBuf {
        self.home.join(relative)
    }

    pub fn text_path(&self, relative: &str) -> String {
        self.path(relative).into_os_string().into_string().unwrap()
    }

    pub fn write(&self, relative: &str, contents: impl AsRef<[u8]>, minutes_ago: u64) {
        let path = self.path(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, contents).unwrap();
        fs::File::options()
            .append(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(minutes_ago * 60))
            .unwrap();
    }

    pub fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    pub fn collect(&self, tools: &[&str]) {
        self.state().configuration = json!({
            "_tag": "Configure",
            "discoveryRoots": [self.path("Projects")],
            "schedule": {"statusSeconds": 600, "discoverySeconds": 600, "githubSeconds": 600},
            "archiveFolder": null,
            "collectSessions": tools,
            "limitTools": ["codex", "claude-code", "grok-build"]
        });
        self.configure();
    }

    pub fn configure(&self) {
        self.sending.send_replace(Sending::Configuration);
    }

    pub fn check_again(&self) {
        self.sending
            .send_replace(Sending::ConfigurationAfterTurningCollectionOff);
    }

    pub fn send(&self, command: Value) {
        self.send_commands(vec![command]);
    }

    pub fn send_commands(&self, commands: Vec<Value>) {
        self.sending.send_replace(Sending::Commands(commands));
    }

    pub fn refresh_limits(&self) {
        self.send(json!({"_tag": "RefreshLimits"}));
    }

    pub fn command(&self, arguments: &[&str]) -> Command {
        self.command_at(Path::new(env!("CARGO_BIN_EXE_fleetfrog")), arguments)
    }

    pub fn command_at(&self, executable: &Path, arguments: &[&str]) -> Command {
        let mut command = Command::new(executable);
        let inherited = std::env::var_os("PATH").unwrap();
        let paths = std::iter::once(self.path("bin")).chain(std::env::split_paths(&inherited));
        command
            .env_clear()
            .env("PATH", std::env::join_paths(paths).unwrap())
            .env("HOME", &self.home)
            .env("GIT_CONFIG_GLOBAL", self.path("gitconfig"))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("FLEETFROG_INSTANCE", "dev")
            .env("FLEETFROG_CONFIG_DIR", self.path("config"))
            .args(arguments)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        command
    }

    pub fn start(&mut self) {
        self.start_command(self.command(&["agent", "run"]));
    }

    pub fn start_command(&mut self, mut command: Command) {
        self.agent = Some(command.spawn().unwrap());
    }

    pub fn start_with(&mut self, variable: &str, value: &str) {
        let mut command = self.command(&["agent", "run"]);

        command.env(variable, value);
        self.agent = Some(command.spawn().unwrap());
    }

    pub fn start_logging(&mut self, path: &Path) {
        let log = fs::File::create(path).unwrap();
        let mut command = self.command(&["agent", "run"]);

        command.stdout(log.try_clone().unwrap()).stderr(log);
        self.agent = Some(command.spawn().unwrap());
    }

    pub async fn with_a_dashboard_open() -> Self {
        let world = World::new().await;

        world.state().configuration["schedule"]["dashboardVisible"] = json!(true);
        world
    }

    pub async fn stop_as_a_service_does(&mut self) {
        let mut agent = self.agent.take().unwrap();
        request_shutdown(&agent);
        agent.wait().await.unwrap();
    }

    pub async fn stop(&mut self) {
        let mut agent = self.agent.take().unwrap();
        agent.kill().await.unwrap();
    }

    pub async fn until(&self, what: &str, reached: impl Fn(&State) -> bool) {
        let mut changes = self.changed.subscribe();
        let waiting = async {
            while !reached(&self.state()) {
                changes.changed().await.unwrap();
            }
        };
        if tokio::time::timeout(Duration::from_secs(30), waiting)
            .await
            .is_err()
        {
            let state = self.state();
            panic!(
                "timed out waiting until {what}: {:?} {} {}",
                state.stored.keys(),
                state.counts,
                state.requests.join(" ")
            );
        }
    }

    pub async fn until_collected(&self, keys: &[String]) {
        self.until("sessions are collected", |state| {
            keys.iter().all(|key| {
                state
                    .stored
                    .get(key)
                    .is_some_and(|session| session.is_complete())
            })
        })
        .await;
    }

    pub fn stored(&self, key: &str) -> Stored {
        self.state().stored[key].clone()
    }

    pub fn git(&self, folder: &str, arguments: &[&str]) {
        fs::create_dir_all(self.path(folder)).unwrap();
        let output = std::process::Command::new("git")
            .current_dir(self.path(folder))
            .env("GIT_CONFIG_GLOBAL", self.path("gitconfig"))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.test"])
            .args(arguments)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    }

    pub fn git_never_answers_in_documents(&self) {
        let script = r#"#!/bin/sh
[ "$1" = -C ] && cd "$2"
case "$(pwd)" in */Documents/*) exec sleep 40 ;; esac
PATH="${PATH#*:}" exec git "$@"
"#;
        self.program("git", script);
    }

    pub fn program(&self, name: &str, script: &str) {
        let path = format!("bin/{name}");

        self.write(&path, script, 0);
        fs::set_permissions(self.path(&path), fs::Permissions::from_mode(0o700)).unwrap();
    }

    pub fn repository(&self, folder: &str, remote: Option<&str>) {
        self.git(folder, &["init", "-q", "-b", "main"]);
        self.git(folder, &["commit", "-q", "--allow-empty", "-m", folder]);
        if let Some(remote) = remote {
            self.git(folder, &["remote", "add", "origin", remote]);
        }
    }
}

fn request_shutdown(agent: &Child) {
    // SAFETY: signals a child this world started and hasn't waited for yet.
    unsafe { libc::kill(agent.id().unwrap() as i32, libc::SIGTERM) };
}

impl Drop for World {
    fn drop(&mut self) {
        if let Some(mut agent) = self.agent.take() {
            request_shutdown(&agent);
            let deadline = Instant::now() + Duration::from_secs(30);
            loop {
                match agent.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(1));
                    }
                    _ => {
                        let _ = agent.start_kill();
                        return;
                    }
                }
            }
        }
        if !std::thread::panicking() {
            fs::remove_dir_all(&self.home).unwrap();
        }
    }
}

async fn serve(
    socket: TcpStream,
    state: &Mutex<State>,
    changed: &watch::Sender<()>,
    mut sending: watch::Receiver<Sending>,
) {
    let mut socket = accept_async(socket).await.unwrap();
    let mut commands = None;
    state.lock().unwrap().connections += 1;
    loop {
        let frame = tokio::select! {
            frame = socket.next() => frame,
            Ok(()) = sending.changed(), if commands.is_some() => {
                let configuration = state.lock().unwrap().configuration.clone();
                let values = match *sending.borrow_and_update() {
                    Sending::Configuration => vec![configuration],
                    Sending::ConfigurationAfterTurningCollectionOff => {
                        let mut off = configuration.clone();
                        off["collectSessions"] = json!([]);
                        vec![off, configuration]
                    }
                    Sending::Commands(ref commands) => commands.clone(),
                };
                let chunk = json!({"_tag":"Chunk","requestId":commands,"values":values});
                if socket.send(Message::text(chunk.to_string())).await.is_err() {
                    return;
                }
                continue;
            }
        };
        let Some(Ok(frame)) = frame else {
            return;
        };
        let bytes = frame.len() as u64;
        let speed = state.lock().unwrap().bytes_per_second;
        if let Some(speed) = speed {
            tokio::time::sleep(Duration::from_millis(bytes * 1000 / speed)).await;
        }
        let Some(text) = state.lock().unwrap().read(frame) else {
            return;
        };
        let request: Value = serde_json::from_str(&text).unwrap();
        state.lock().unwrap().received.push(text);
        let reply = match request["_tag"].as_str().unwrap() {
            "Ping" => json!({"_tag":"Pong"}),
            "Request" if request["tag"] == "Connect" => {
                state.lock().unwrap().requests.push("Connect".into());
                commands = Some(request["id"].clone());
                sending.mark_changed();
                continue;
            }
            "Request" => {
                let answer = state.lock().unwrap().answer(&request);
                changed.send_replace(());
                match answer {
                    Answer::Reply(value) => json!({
                        "_tag":"Exit",
                        "requestId":request["id"],
                        "exit":{"_tag":"Success","value":value}
                    }),
                    Answer::Silence => continue,
                    Answer::Drop => return,
                }
            }
            _ => continue,
        };
        if socket.send(Message::text(reply.to_string())).await.is_err() {
            return;
        }
    }
}
