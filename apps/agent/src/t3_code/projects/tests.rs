use std::sync::{Arc, Mutex as Shared};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use futures_util::SinkExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message;
use url::Url;

use super::*;
use crate::test_support::Sandbox;

#[derive(Default)]
struct T3 {
    projects: Vec<Value>,
    threads: Vec<Value>,
    settings: Value,
    commands: Vec<Value>,
    ignores: Option<&'static str>,
    refuses: Option<&'static str>,
}

impl T3 {
    fn mutate(&mut self, command: Value) -> (&'static str, Value) {
        self.commands.push(command.clone());

        if self.refuses.is_some_and(|field| !command[field].is_null()) {
            return (
                "400 Bad Request",
                json!({"detail": "'missing' is not a folder on this machine."}),
            );
        }

        let id = command["projectId"].as_str().unwrap();

        if command["type"] == "project.create" {
            let folders = named_paths(&command["trackedFolders"]);

            self.projects.push(saved(
                id,
                command["title"].as_str().unwrap(),
                command["workspaceRoot"].as_str().unwrap(),
                &folders,
            ));
        }

        let ignores = self.ignores;
        let project = self
            .projects
            .iter_mut()
            .find(|project| project["id"] == id)
            .unwrap();

        for (field, value) in command.as_object().unwrap() {
            match field.as_str() {
                field if ignores == Some(field) => {}
                "title" | "projectIcon" | "faviconPath" => project[field] = value.clone(),
                "archived" => {
                    project["archivedAt"] = if value == true {
                        json!("2026-12-31T00:00:00.000Z")
                    } else {
                        Value::Null
                    };
                }
                "trackFolders" => {
                    for path in named_paths(value) {
                        project["trackedFolders"]
                            .as_array_mut()
                            .unwrap()
                            .push(json!({"path": path, "name": "added"}));
                    }
                }
                _ => {}
            }
        }

        ("200 OK", project.clone())
    }

    fn answer(&mut self, request: &str, body: &[u8]) -> (&'static str, Value) {
        match request {
            "GET /api/projects" => ("200 OK", json!({"projects": self.projects})),
            "GET /api/orchestration/shell?omitIdleSubagents=1" => (
                "200 OK",
                json!({"threads": self.threads, "archivedThreads": []}),
            ),
            "POST /api/projects/mutate" => self.mutate(serde_json::from_slice(body).unwrap()),
            _ => ("404 Not Found", Value::Null),
        }
    }
}

fn named_paths(folders: &Value) -> Vec<&str> {
    folders
        .as_array()
        .unwrap()
        .iter()
        .map(|folder| {
            assert!(folder["name"].as_str().is_some_and(|name| !name.is_empty()));
            folder["path"].as_str().unwrap()
        })
        .collect()
}

fn saved(id: &str, title: &str, folder: &str, added: &[&str]) -> Value {
    let folders: Vec<Value> = added
        .iter()
        .map(|path| json!({"path": path, "name": "added"}))
        .collect();

    json!({
        "id": id,
        "title": title,
        "workspaceRoot": folder,
        "trackedFolders": folders,
        "projectIcon": null,
        "faviconPath": null,
        "archivedAt": null,
        "deletedAt": null,
        "scripts": [],
        "defaultModelSelection": null,
        "defaultThreadEnvMode": null,
        "autoPull": false,
        "aFieldFromANewerVersion": true,
    })
}

fn idle(project: &str) -> Value {
    json!({
        "projectId": project,
        "status": "idle",
        "interactionMode": "default",
        "hasActionableProposedPlan": false,
        "pendingRuntimeRequest": null,
        "latestVisibleMessage": {"text": "private"},
    })
}

async fn answer_settings(stream: TcpStream, settings: Value) {
    let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
    let question = socket.next().await.unwrap().unwrap().into_text().unwrap();
    let question: Value = serde_json::from_str(&question).unwrap();
    let exit = json!({
        "_tag": "Exit",
        "requestId": question["id"],
        "exit": {"_tag": "Success", "value": settings},
    });

    assert_eq!(question["tag"], "server.getSettings");
    socket.send(Message::text("[]")).await.unwrap();
    socket.send(Message::text(exit.to_string())).await.unwrap();
}

async fn answer_request(mut stream: TcpStream, t3: Arc<Shared<T3>>) {
    let mut head = [0; 3];

    while stream.peek(&mut head).await.unwrap() < 3 {}

    let mut start = [0; 8];
    stream.peek(&mut start).await.unwrap();

    if start.starts_with(b"GET /ws") {
        let settings = t3.lock().unwrap().settings.clone();

        return answer_settings(stream, settings).await;
    }

    let mut received = Vec::new();
    let (head, size) = loop {
        let mut part = [0; 16 * 1024];
        let size = stream.read(&mut part).await.unwrap();

        received.extend_from_slice(&part[..size]);

        let text = String::from_utf8_lossy(&received);

        if let Some(end) = text.find("\r\n\r\n") {
            break (text[..end].to_string(), end + 4);
        }
    };
    let length = head
        .lines()
        .find_map(|line| line.strip_prefix("Content-Length: "))
        .map_or(0, |length| length.parse().unwrap());

    while received.len() < size + length {
        stream.read_buf(&mut received).await.unwrap();
    }

    assert!(head.contains("Authorization: Bearer token"));

    let (request, _) = head.split_once(" HTTP/1.1").unwrap();
    let (status, body) = t3.lock().unwrap().answer(request, &received[size..]);
    let body = body.to_string();
    let answer = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );

    stream.write_all(answer.as_bytes()).await.unwrap();
}

struct Machine {
    home: Sandbox,
    t3: Arc<Shared<T3>>,
    server: T3Server,
}

impl Machine {
    async fn new(folders: &[&str]) -> Self {
        let home = Sandbox::new();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
        let t3 = Arc::new(Shared::new(T3 {
            settings: json!({"projectSettingsFolded": true, "projectSettingsOverrides": {}}),
            ..T3::default()
        }));

        for folder in folders {
            std::fs::create_dir_all(home.path(folder)).unwrap();
        }

        tokio::spawn({
            let t3 = t3.clone();

            async move {
                while let Ok((stream, _)) = listener.accept().await {
                    tokio::spawn(answer_request(stream, t3.clone()));
                }
            }
        });

        Self {
            home,
            t3,
            server: T3Server::at_address(address),
        }
    }

    fn save(&self, id: &str, folder: &str, added: &[&str]) {
        let added: Vec<String> = added.iter().map(|folder| self.home.path(folder)).collect();
        let added: Vec<&str> = added.iter().map(String::as_str).collect();

        self.t3
            .lock()
            .unwrap()
            .projects
            .push(saved(id, id, &self.home.path(folder), &added));
    }

    fn set(&self, id: &str, field: &str, value: Value) {
        let mut t3 = self.t3.lock().unwrap();
        let project = t3.projects.iter_mut().find(|project| project["id"] == id);

        project.unwrap()[field] = value;
    }

    fn folder(&self, path: &str) -> Value {
        json!({"path": self.home.path(path), "repository": true})
    }

    async fn read(&self, folders: &[&str]) -> Vec<Project> {
        let folders: Vec<String> = folders.iter().map(|path| self.home.path(path)).collect();

        read(&self.server, &folders).await.unwrap()
    }

    async fn change(&self, change: Value) -> (ChangeResult, Option<Unavailable>) {
        let changes = [serde_json::from_value(change).unwrap()];
        let repositories = ["web", "api", "docs"].map(|path| self.home.path(path));
        let (mut results, stopped) = super::change(
            &self.server,
            &changes,
            &HashSet::from(repositories),
            &self.home.path("pictures"),
            || Ok(()),
        )
        .await;

        (
            results.pop().unwrap_or(ChangeResult {
                id: String::new(),
                problem: None,
                leftovers: Vec::new(),
            }),
            stopped,
        )
    }

    fn update_of(&self, id: &str) -> Value {
        json!({
            "id": "apply",
            "project": {"_tag": "Existing", "id": id, "folder": self.home.path("web")},
            "title": null,
            "icon": null,
            "folders": [],
            "restore": false,
            "archive": [],
        })
    }

    fn commands(&self) -> Vec<Value> {
        std::mem::take(&mut self.t3.lock().unwrap().commands)
    }
}

fn with(mut change: Value, fields: Value) -> Value {
    for (field, value) in fields.as_object().unwrap() {
        change[field] = value.clone();
    }

    change
}

#[tokio::test]
async fn reports_only_projects_that_use_a_requested_folder() {
    let machine = Machine::new(&["web", "api", "private"]).await;

    std::os::unix::fs::symlink(machine.home.path("web"), machine.home.path("link")).unwrap();
    machine.save("orchard", "link", &["api"]);
    machine.save("private", "private", &[]);
    machine.save("deleted", "web", &[]);
    machine.set("deleted", "deletedAt", json!("2026-12-31T00:00:00.000Z"));

    let projects = machine.read(&["web"]).await;

    assert_eq!(
        projects,
        [Project {
            id: "orchard".into(),
            title: "orchard".into(),
            folder: Folder {
                path: machine.home.path("link"),
                requested_path: Some(machine.home.path("web")),
            },
            added_folders: vec![Folder {
                path: machine.home.path("api"),
                requested_path: None,
            }],
            icon: None,
            archived: false,
            unfinished: false,
            own_settings: Some(OwnSettings::default()),
        }]
    );
}

#[tokio::test]
async fn lists_projects_even_if_it_cannot_read_their_threads() {
    let machine = Machine::new(&["web"]).await;
    machine.save("orchard", "web", &[]);
    machine.t3.lock().unwrap().threads = vec![json!({})];

    assert_eq!(machine.read(&["web"]).await[0].id, "orchard");
}

#[tokio::test]
async fn names_the_settings_a_project_has_of_its_own() {
    let machine = Machine::new(&["web"]).await;

    machine.save("orchard", "web", &[]);
    machine.set("orchard", "scripts", json!([{"name": "Old"}]));

    let read_with = async |settings| {
        machine.t3.lock().unwrap().settings = settings;
        machine.read(&["web"]).await.remove(0).own_settings
    };
    let overrides = json!({"orchard": {
        "defaultProjectScripts": [{"name": "Prune"}],
        "defaultModelSelection": {"model": "private"},
        "aNewSetting": 1,
    }});

    assert_eq!(
        read_with(json!({"projectSettingsFolded": true, "projectSettingsOverrides": overrides}))
            .await,
        Some(OwnSettings {
            scripts: vec!["Prune".into()],
            default_model: true,
            new_threads: false,
            others: 1,
        })
    );
    assert_eq!(
        read_with(json!({"projectSettingsFolded": false, "projectSettingsOverrides": {}})).await,
        Some(OwnSettings {
            scripts: vec!["Old".into()],
            ..OwnSettings::default()
        })
    );
    assert_eq!(
        read_with(json!({
            "projectSettingsFolded": true,
            "projectSettingsOverrides": {"orchard": {
                "defaultProjectScripts": [],
                "defaultModelSelection": null,
                "defaultThreadEnvMode": null,
            }},
        }))
        .await,
        Some(OwnSettings {
            scripts: Vec::new(),
            default_model: true,
            new_threads: true,
            others: 1,
        })
    );
    assert_eq!(read_with(json!({"renamed": true})).await, None);
    assert_eq!(
        read_with(json!({
            "projectSettingsFolded": true,
            "projectSettingsOverrides": {"orchard": {"defaultProjectScripts": "changed"}},
        }))
        .await,
        None
    );
}

#[test]
fn only_a_thread_with_nothing_left_to_do_is_finished() {
    let unfinished = |fields| {
        serde_json::from_value::<Thread>(with(idle("orchard"), fields))
            .unwrap()
            .is_unfinished()
    };

    for status in FINISHED {
        assert!(!unfinished(json!({"status": status})), "{status}");
    }

    for fields in [
        json!({"status": "queued"}),
        json!({"status": "running"}),
        json!({"status": "waiting"}),
        json!({"status": "a new status"}),
        json!({"status": "completed", "pendingRuntimeRequest": {"kind": "question"}}),
        json!({"status": "interrupted", "handoffBlocked": true}),
        json!({"activityRunStatus": "running"}),
        json!({"pendingBackgroundTasks": [{"kind": "command"}]}),
        json!({"blockedOnThreadWait": true}),
        json!({"pendingGuestMessageCount": 1}),
        json!({"limitRecovery": {"autoResume": true}}),
        json!({
            "status": "completed",
            "interactionMode": "plan",
            "hasActionableProposedPlan": true,
        }),
    ] {
        assert!(unfinished(fields.clone()), "{fields}");
    }

    assert!(!unfinished(json!({"limitRecovery": {"autoResume": false}})));
    assert!(!unfinished(json!({"interactionMode": "plan"})));
    assert!(!unfinished(json!({"hasActionableProposedPlan": true})));
    assert!(!unfinished(
        json!({"status": "running", "deletedAt": "2026-12-31T00:00:00.000Z"})
    ));
}

#[tokio::test]
async fn combines_repositories_then_archives_what_is_left_over() {
    let machine = Machine::new(&["web", "api"]).await;

    machine.save("api", "api", &[]);

    let change = json!({
        "id": "apply",
        "project": {
            "_tag": "New",
            "id": "orchard",
            "title": "Orchard",
            "folder": machine.folder("web"),
        },
        "title": null,
        "icon": {"_tag": "Lucide", "name": "apple", "color": "green"},
        "folders": [machine.folder("api")],
        "restore": false,
        "archive": ["api"],
    });
    let archived = ChangeResult {
        id: "apply".into(),
        problem: None,
        leftovers: vec![Leftover {
            id: "api".into(),
            outcome: LeftoverOutcome::Archived,
        }],
    };

    assert_eq!(
        machine.change(change.clone()).await,
        (archived.clone(), None)
    );
    assert_eq!(
        machine.commands(),
        [
            json!({
                "type": "project.create",
                "commandId": "apply:create",
                "projectId": "orchard",
                "title": "Orchard",
                "workspaceRoot": machine.home.path("web"),
                "trackedFolders": [{"path": machine.home.path("api"), "name": "api"}],
            }),
            json!({
                "type": "project.update",
                "commandId": "apply:update",
                "projectId": "orchard",
                "projectIcon": {"kind": "lucide", "name": "apple", "color": "green"},
            }),
            json!({
                "type": "project.update",
                "commandId": "apply:archive:api",
                "projectId": "api",
                "archived": true,
            }),
        ]
    );

    assert_eq!(machine.change(change).await, (archived, None));
    assert_eq!(machine.commands(), [] as [Value; 0]);
}

#[tokio::test]
async fn sets_a_picture_and_deletes_it_once_unused() {
    let machine = Machine::new(&["web"]).await;
    let png = STANDARD.encode(b"\x89PNG\r\n\x1a\napple");
    let icon = |icon| with(machine.update_of("orchard"), json!({ "icon": icon }));
    let pictures = machine.home.path("pictures");
    let count = || std::fs::read_dir(&pictures).unwrap().count();

    machine.save("orchard", "web", &[]);
    machine.set(
        "orchard",
        "projectIcon",
        json!({"kind": "emoji", "emoji": "🍏"}),
    );

    let picture = icon(json!({"_tag": "Picture", "png": png}));

    assert_eq!(machine.change(picture.clone()).await.0.problem, None);

    let command = machine.commands().remove(0);

    assert_eq!(command["projectIcon"], Value::Null);
    assert!(command.as_object().unwrap().contains_key("projectIcon"));
    assert!(std::path::Path::new(command["faviconPath"].as_str().unwrap()).is_file());

    machine.change(picture).await;
    delete_unused_pictures(&machine.server, &pictures).await;
    assert_eq!(machine.commands(), [] as [Value; 0]);
    assert_eq!(count(), 1);

    machine.set("orchard", "faviconPath", Value::Null);
    delete_unused_pictures(&machine.server, &pictures).await;
    assert_eq!(count(), 0);

    let invalid = icon(json!({"_tag": "Picture", "png": STANDARD.encode("<svg/>")}));

    assert_eq!(
        machine.change(invalid).await.0.problem,
        Some(Problem::InvalidPicture {})
    );
}

#[tokio::test]
async fn archives_a_project_with_a_live_thread_but_leaves_projects_that_do_not_match() {
    let machine = Machine::new(&["web", "api", "docs"]).await;

    machine.save("orchard", "web", &["api"]);
    machine.save("api", "api", &[]);
    machine.save("docs", "docs", &[]);
    machine.save("mixed", "api", &["docs"]);
    machine.t3.lock().unwrap().threads = vec![with(idle("api"), json!({"status": "queued"}))];

    let archive = |ids: &[&str]| with(machine.update_of("orchard"), json!({ "archive": ids }));
    let (result, stopped) = machine
        .change(archive(&["api", "docs", "mixed", "missing", "orchard"]))
        .await;
    let outcomes: Vec<LeftoverOutcome> = result
        .leftovers
        .iter()
        .map(|leftover| leftover.outcome)
        .collect();

    assert_eq!(stopped, None);
    assert_eq!(
        outcomes,
        [
            LeftoverOutcome::Archived,
            LeftoverOutcome::ProjectChanged,
            LeftoverOutcome::ProjectChanged,
            LeftoverOutcome::ProjectChanged,
            LeftoverOutcome::ProjectChanged,
        ]
    );
    let commands = machine.commands();
    assert_eq!(commands.len(), 1);
    assert_eq!(commands[0]["projectId"], "api");
    assert_eq!(commands[0]["archived"], true);

    machine.set("orchard", "archivedAt", json!("2026-12-31T00:00:00.000Z"));

    for change in [machine.update_of("missing"), archive(&["docs"])] {
        let (result, _) = machine.change(change).await;

        assert_eq!(result.problem, Some(Problem::ProjectChanged {}));
        assert_eq!(result.leftovers, []);
    }

    assert_eq!(machine.commands(), [] as [Value; 0]);

    let restored = with(machine.update_of("orchard"), json!({"restore": true}));

    assert_eq!(machine.change(restored).await.0.problem, None);
    assert_eq!(machine.commands()[0]["archived"], false);
}

#[tokio::test]
async fn refuses_a_folder_the_agent_does_not_report() {
    let machine = Machine::new(&["web", "api", "private"]).await;

    machine.save("orchard", "web", &[]);

    let add = |folder| with(machine.update_of("orchard"), json!({ "folders": [folder] }));

    for folder in ["private", "docs"] {
        assert_eq!(
            machine.change(add(machine.folder(folder))).await.0.problem,
            Some(Problem::FolderUnavailable {
                path: machine.home.path(folder)
            })
        );
    }

    assert_eq!(machine.commands(), [] as [Value; 0]);

    let linked = json!({"path": machine.home.path("private"), "repository": false});

    assert_eq!(machine.change(add(linked)).await.0.problem, None);
}

#[tokio::test]
async fn stops_when_t3_code_does_something_else() {
    let machine = Machine::new(&["web", "api"]).await;
    let change = with(
        machine.update_of("orchard"),
        json!({"folders": [machine.folder("api")], "archive": ["api"]}),
    );

    machine.save("orchard", "web", &[]);
    machine.save("api", "api", &[]);
    machine.t3.lock().unwrap().refuses = Some("trackFolders");

    let (result, stopped) = machine.change(change.clone()).await;

    assert_eq!(stopped, None);
    assert_eq!(result.leftovers, []);
    assert_eq!(
        result.problem,
        Some(Problem::Refused {
            detail: Some("'missing' is not a folder on this machine.".into())
        })
    );

    {
        let mut t3 = machine.t3.lock().unwrap();

        t3.refuses = None;
        t3.ignores = Some("trackFolders");
    }

    assert_eq!(
        machine.change(change).await.1,
        Some(Unavailable::Unrecognised)
    );
    assert_eq!(machine.commands().len(), 2);
}

#[tokio::test]
async fn an_unfamiliar_project_list_changes_nothing() {
    let machine = Machine::new(&["web"]).await;
    let change = with(machine.update_of("orchard"), json!({"title": "Orchard"}));

    machine.save("orchard", "web", &[]);
    machine.t3.lock().unwrap().projects[0]
        .as_object_mut()
        .unwrap()
        .remove("trackedFolders");

    assert_eq!(
        machine.change(change).await.1,
        Some(Unavailable::Unrecognised)
    );
    assert_eq!(machine.commands(), [] as [Value; 0]);
}

#[tokio::test]
async fn leaves_a_project_whose_main_folder_moved_since_the_preview() {
    let machine = Machine::new(&["web", "api"]).await;

    machine.save("orchard", "api", &[]);

    let existing = with(machine.update_of("orchard"), json!({"title": "Orchard"}));
    let created = with(
        existing.clone(),
        json!({"project": {
            "_tag": "New",
            "id": "orchard",
            "title": "Orchard",
            "folder": machine.folder("web"),
        }}),
    );

    for change in [existing, created] {
        assert_eq!(
            machine.change(change).await.0.problem,
            Some(Problem::ProjectChanged {})
        );
    }

    assert_eq!(machine.commands(), [] as [Value; 0]);
}

#[tokio::test]
async fn stops_before_the_next_change_or_archive_once_the_permission_is_off() {
    let machine = Machine::new(&["web", "api"]).await;
    let change = |title| {
        let fields = json!({"title": title, "archive": ["api", "docs"]});

        serde_json::from_value(with(machine.update_of("orchard"), fields)).unwrap()
    };

    machine.save("orchard", "web", &["api"]);
    machine.save("api", "api", &[]);

    for (allowed_checks, sent) in [(0, 0), (1, 1), (2, 2)] {
        let checks = std::cell::Cell::new(0);
        let title = format!("Orchard {allowed_checks}");
        let (_, stopped) = super::change(
            &machine.server,
            &[change(title), change("Plum".into())],
            &HashSet::new(),
            &machine.home.path("pictures"),
            || {
                checks.set(checks.get() + 1);

                if checks.get() <= allowed_checks {
                    Ok(())
                } else {
                    Err(Unavailable::NotAllowed)
                }
            },
        )
        .await;

        assert_eq!(stopped, Some(Unavailable::NotAllowed));
        assert_eq!(machine.commands().len(), sent, "{allowed_checks}");
    }
}
