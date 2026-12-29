use super::*;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;

struct Fixture {
    daemon: String,
    exits: bool,
    unhealthy: bool,
    restart_on_tag: bool,
    interrupt_retag: bool,
    upload_on_stop: bool,
    tidy_on_stop: bool,
    runtime: bool,
    entry: Journal,
    old: Value,
    new: Value,
    changes: Vec<String>,
    paths: Vec<Value>,
    tag: String,
}

impl Fixture {
    fn new(phase: Phase) -> Self {
        let old_image = image('a', "1");
        let target = image('b', "2");
        let mut old = container(&old_image);
        let plan = definition::plan(&old, &old_image, &target, "app:stable").unwrap();
        let review = Review {
            id: "1".repeat(64),
            name: "test-app-1".into(),
            tag: "app:stable".into(),
            previous: old_image["Id"].as_str().unwrap().into(),
            target: target["Id"].as_str().unwrap().into(),
            digest: "digest".into(),
            settings: "config".into(),
            files: files::Files::default(),
            volumes: plan.volumes.clone(),
            changes: vec![],
            shared: vec![],
        };
        let tag = review.previous.clone();
        let mut entry = Journal::new("original".into(), review, &plan, Some(tag.clone()));
        entry.phase = phase;
        let mut new = old.clone();
        new["Id"] = json!("2".repeat(64));
        new["Image"] = target["Id"].clone();
        new["Config"]["Labels"][TOKEN] = json!(entry.token);
        new["Config"]["Labels"][SOURCE] = json!(entry.review.tag);
        new["HostConfig"]["RestartPolicy"] = json!({"Name":"no","MaximumRetryCount":0});
        if phase != Phase::Stage {
            entry.next = Some("2".repeat(64));
            old["Name"] = json!(format!("/{}", entry.backup()));
            old["HostConfig"]["RestartPolicy"] = new["HostConfig"]["RestartPolicy"].clone();
            old["State"] = json!({"Status":"exited","Running":false});
        } else {
            new["Name"] = json!(format!("/{}", entry.temporary()));
        }
        if matches!(phase, Phase::Stage | Phase::Swap) {
            new["State"] = json!({"Status":"created","Running":false});
        }
        if matches!(phase, Phase::Failed | Phase::Restore) {
            new["State"] = json!({"Status":"exited","Running":false});
        }
        Self {
            daemon: "original".into(),
            exits: false,
            unhealthy: false,
            restart_on_tag: false,
            interrupt_retag: false,
            upload_on_stop: false,
            tidy_on_stop: false,
            runtime: false,
            old,
            new,
            entry,
            changes: vec![],
            paths: vec![],
            tag,
        }
    }

    fn reply(&mut self, method: &str, path: &str, data: Value) -> (u16, Value) {
        if path == "/info" {
            return (200, json!({"ID":self.daemon}));
        }
        if path.starts_with("/containers/create?name=") {
            assert_eq!(method, "POST");
            assert_eq!(self.old["State"]["Running"], true);
            assert!(self.new.is_null());
            let mut config = data;
            self.new = self.old.clone();
            self.new["Name"] = json!(format!("/{}", path.split_once('=').unwrap().1));
            self.new["Id"] = json!("2".repeat(64));
            self.new["Image"] = config["Image"].clone();
            self.new["HostConfig"] = config
                .as_object_mut()
                .unwrap()
                .remove("HostConfig")
                .unwrap();
            self.new["NetworkSettings"]["Networks"] = config
                .as_object_mut()
                .unwrap()
                .remove("NetworkingConfig")
                .unwrap()["EndpointsConfig"]
                .clone();
            config["Hostname"] = json!("2".repeat(12));
            self.new["Config"] = config;
            self.new["State"] = json!({"Status":"created","Running":false});
            return (201, json!({"Id":self.new["Id"]}));
        }
        if path.ends_with("/changes") {
            return (200, json!(self.paths));
        }
        if method == "HEAD" {
            assert!(path.starts_with(&format!(
                "/containers/{}/archive?path=",
                self.entry.review.id
            )));
            self.changes.push("stat".into());
            return (404, Value::Null);
        }
        if path == "/containers/json?all=1" {
            let rows=[&self.old,&self.new].into_iter().filter(|v|!v.is_null()).map(|v|json!({
              "Id":v["Id"],"Names":[v["Name"]],"Image":"app:stable","ImageID":v["Image"],
              "State":v["State"]["Status"],"Status":"Up","Labels":v["Config"]["Labels"],"Created":1
            })).collect();
            return (200, Value::Array(rows));
        }
        if path == "/images/docker.io/library/app:stable/json" {
            return (200, json!({"Id":self.tag}));
        }
        if path == format!("/images/{}/json", self.entry.review.previous) {
            return (200, json!({"Id":self.entry.review.previous}));
        }
        if path
            == format!(
                "/images/{}/tag?repo=docker.io%2Flibrary%2Fapp&tag=stable",
                self.entry.review.previous
            )
        {
            assert_eq!(method, "POST");
            assert_eq!(self.tag, self.entry.review.target);
            self.tag = self.entry.review.previous.clone();
            self.changes.push("restore tag".into());
            if self.interrupt_retag {
                return (500, Value::Null);
            }
            return (201, Value::Null);
        }
        if path.starts_with("/images/") {
            assert_eq!(
                path,
                format!(
                    "/images/{}/tag?repo=docker.io%2Flibrary%2Fapp&tag=stable",
                    self.entry.review.target
                )
            );
            if self.restart_on_tag {
                self.new["State"]["StartedAt"] = json!("2026-12-30T09:59:00Z");
            }
            self.tag = self.entry.review.target.clone();
            self.changes.push("tag".into());
            return (201, Value::Null);
        }
        let (key, action) = path
            .strip_prefix("/containers/")
            .unwrap()
            .split_once(['/', '?'])
            .unwrap();
        let next = key == "2".repeat(64) || key == self.entry.temporary();
        assert!(next || key == self.entry.review.id);
        let item = if next { &mut self.new } else { &mut self.old };
        if item.is_null() {
            return (404, Value::Null);
        }
        if method == "GET" {
            assert_eq!(action, "json");
            return (200, item.clone());
        }
        self.changes
            .push(format!("{} {}", if next { "new" } else { "old" }, action));
        match action {
            "update" => item["HostConfig"]["RestartPolicy"] = data["RestartPolicy"].clone(),
            "stop" => {
                if self.tidy_on_stop && !next {
                    self.paths.retain(|change| change["Path"] != "/service.pid");
                    self.runtime = true;
                }
                if self.upload_on_stop && !next {
                    self.paths.push(json!({"Path":"/photo.jpg","Kind":1}));
                }
                item["State"] = json!({"Status":"exited","Running":false});
            }
            "start" => {
                if next {
                    assert!(self.old.is_null() || self.old["State"]["Running"] == false);
                    self.new["State"] = json!({"Status":"running","Running":true,"StartedAt":"2026-12-30T06:00:00Z"});
                    if self.unhealthy {
                        self.new["State"]["Health"] = json!({"Status":"unhealthy"});
                    }
                } else {
                    assert!(self.new.is_null());
                    if !self.exits {
                        self.old["State"] = json!({"Status":"running","Running":true});
                    }
                }
            }
            "v=false&force=false" => {
                assert_eq!(method, "DELETE");
                assert_eq!(item["State"]["Running"], false);
                *item = Value::Null;
            }
            _ => item["Name"] = json!(format!("/{}", action.strip_prefix("rename?name=").unwrap())),
        }
        (204, Value::Null)
    }

    async fn serve(&mut self, listener: UnixListener) {
        loop {
            let (conn, _) = listener.accept().await.unwrap();
            let mut conn = BufReader::new(conn);
            let mut first = String::new();
            conn.read_line(&mut first).await.unwrap();
            let mut fields = first.split_whitespace();
            let method = fields.next().unwrap();
            let path = fields.next().unwrap();
            let mut len = 0;
            loop {
                let mut line = String::new();
                assert!(conn.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(s) = line.strip_prefix("Content-Length: ") {
                    len = s.trim().parse().unwrap()
                }
            }
            let mut bytes = vec![0; len];
            conn.read_exact(&mut bytes).await.unwrap();
            let data = if len == 0 {
                Value::Null
            } else {
                serde_json::from_slice(&bytes).unwrap()
            };
            if self.runtime && method == "HEAD" {
                use base64::Engine;
                let stat = base64::engine::general_purpose::STANDARD
                    .encode(r#"{"mode":420,"mtime":"2026-12-29T23:14:17.123Z"}"#);
                conn.write_all(
                    format!("HTTP/1.1 200 OK\r\nX-Docker-Container-Path-Stat: {stat}\r\n\r\n")
                        .as_bytes(),
                )
                .await
                .unwrap();
                continue;
            }
            let (status, reply) = self.reply(method, path, data);
            let body = if reply.is_null() {
                String::new()
            } else {
                reply.to_string()
            };
            conn.write_all(
                format!(
                    "HTTP/1.1 {status} OK\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        }
    }

    async fn resume(&mut self, approve: bool) -> Result<()> {
        let dir = crate::test_support::Sandbox::new();
        let file = dir.path("journal");
        self.entry.record(&file, self.entry.phase).unwrap();
        let mut saved = Journal::load(&file).unwrap().unwrap();
        let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
        let listener = UnixListener::bind(&socket).unwrap();
        let docker = Docker(&socket);
        let result = tokio::select! {
            ()=self.serve(listener)=>unreachable!(),
            answer=async{
                if approve{
                    let review=saved.restore_review(docker).await?;
                    saved.approve_restore(&file,docker,review).await
                }else{
                    if saved.phase==Phase::Restore && saved.review.settings=="config" {saved.review=saved.restore_review(docker).await?;}
                    saved.recover(&file,docker).await
                }
            }=>answer
        };
        std::fs::remove_file(socket).unwrap();
        let current = Journal::load(&file).unwrap();
        if self.exits {
            assert!(current.is_none());
        }
        if result.is_ok() {
            assert!(current.is_none())
        } else {
            if let Some(entry) = current {
                self.entry = entry;
            } else {
                assert!(self.exits);
            }
        }
        result
    }
}

#[tokio::test]
async fn interruption_before_start_restores_the_previous_service_without_removing_volumes() {
    for phase in [Phase::Stage, Phase::Swap, Phase::Restore, Phase::Restart] {
        let mut f = Fixture::new(phase);
        if phase == Phase::Restart {
            f.new = Value::Null;
        }
        f.resume(false).await.unwrap();
        assert!(f.new.is_null());
        assert_eq!(f.old["State"]["Running"], true);
        assert_eq!(f.old["Name"], "/test-app-1");
        assert_eq!(f.old["HostConfig"]["RestartPolicy"], f.entry.restart);
    }
}

#[tokio::test]
async fn after_a_possible_write_both_stay_stopped_until_explicit_approval() {
    let mut f = Fixture::new(Phase::Starting);
    assert_eq!(f.resume(false).await, Err(RESTORE));
    assert_eq!(f.entry.phase, Phase::Failed);
    assert_eq!(f.resume(false).await, Err(RESTORE));
    assert_eq!(f.old["State"]["Running"], false);
    assert_eq!(f.new["State"]["Running"], false);
    assert_eq!(f.changes, ["new stop"]);
    f.resume(true).await.unwrap();
    assert!(f.new.is_null());
    assert_eq!(f.old["State"]["Running"], true);
}

#[tokio::test]
async fn a_recorded_success_finishes_once_without_starting_the_old_service() {
    let mut f = Fixture::new(Phase::Commit);
    f.resume(false).await.unwrap();
    assert!(f.old.is_null());
    assert_eq!(f.new["State"]["Running"], true);
    assert_eq!(f.new["HostConfig"]["RestartPolicy"], f.entry.restart);
    assert_eq!(f.changes, ["new update", "tag", "old v=false&force=false"]);
}

#[tokio::test]
async fn changed_container_identity_or_a_running_replacement_blocks_recovery() {
    let mut f = Fixture::new(Phase::Swap);
    f.new["Config"]["Labels"][TOKEN] = json!("different");
    assert_eq!(f.resume(false).await, Err(BLOCKED));
    assert!(f.changes.is_empty());
    let mut f = Fixture::new(Phase::Failed);
    f.new["State"] = json!({"Status":"running","Running":true});
    assert_eq!(f.resume(true).await, Err(BLOCKED));
    assert!(f.changes.is_empty());
}

#[tokio::test]
async fn a_failed_health_check_cannot_commit() {
    let mut f = Fixture::new(Phase::Starting);
    f.new["State"]["Health"] = json!({"Status":"unhealthy"});
    let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
    let listener = UnixListener::bind(&socket).unwrap();
    let entry = Fixture::new(Phase::Starting).entry;
    f.new["Config"]["Labels"][TOKEN] = json!(entry.token);
    tokio::select! {
        ()=f.serve(listener)=>unreachable!(),
        reply=entry.startup(Docker(&socket))=>assert_eq!(reply,Err("The new service didn't start cleanly."))
    }
    std::fs::remove_file(socket).unwrap();
    assert!(f.changes.is_empty());
}

#[tokio::test]
async fn removing_a_pid_file_on_shutdown_allows_the_update() {
    swap_after_shutdown(Some("/service.pid")).await;
}

#[tokio::test]
async fn rewriting_an_acknowledged_file_on_shutdown_allows_the_update() {
    swap_after_shutdown(Some("/state.db")).await;
}

#[tokio::test]
async fn stages_and_verifies_before_stopping_then_starts_only_the_replacement() {
    swap_after_shutdown(None).await;
}

async fn swap_after_shutdown(file_at_start: Option<&str>) {
    let mut f = Fixture::new(Phase::Stage);
    let mut entry = Fixture::new(Phase::Stage).entry;
    f.new = Value::Null;
    if let Some(path) = file_at_start {
        f.tidy_on_stop = true;
        f.runtime = path == "/service.pid";
        f.paths.push(json!({"Path":path,"Kind":1}));
    }
    let old = f.old.clone();
    let plan = definition::plan(&old, &image('a', "1"), &image('b', "2"), "app:stable").unwrap();
    let dir = crate::test_support::Sandbox::new();
    let file = dir.path("journal");
    let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
    let listener = UnixListener::bind(&socket).unwrap();
    tokio::select! {
        ()=f.serve(listener)=>unreachable!(),
        reply=async{
            entry.review.files=files::check(Docker(&socket),&old).await?;
            entry.swap(&file,Docker(&socket),&old,plan,||Ok(())).await
        }=>reply.unwrap(),
    }
    std::fs::remove_file(socket).unwrap();
    assert!(Journal::load(&file).unwrap().is_none());
    assert_eq!(f.new["Mounts"], old["Mounts"]);
    assert_eq!(f.new["State"]["Running"], true);
    assert!(f.old.is_null());
    assert_eq!(f.changes.last().unwrap(), "old v=false&force=false");
}

#[tokio::test]
async fn committed_version_restarts_alone_after_a_power_cut() {
    let mut f = Fixture::new(Phase::Commit);
    f.new["State"] = json!({"Status":"exited","Running":false});
    f.resume(false).await.unwrap();
    assert_eq!(
        f.changes,
        ["new start", "new update", "tag", "old v=false&force=false"]
    );
}

#[tokio::test]
async fn manual_removal_does_not_strand_an_unrelated_service() {
    let mut f = Fixture::new(Phase::Failed);
    f.old = Value::Null;
    f.resume(false).await.unwrap();
    assert!(f.changes.is_empty());
    let mut f = Fixture::new(Phase::Failed);
    f.new = Value::Null;
    f.resume(true).await.unwrap();
    assert_eq!(f.old["State"]["Running"], true);
}

#[tokio::test]
async fn a_later_run_invalidates_restore_consent() {
    let mut f = Fixture::new(Phase::Failed);
    let mut entry = Fixture::new(Phase::Failed).entry;
    f.new["Config"]["Labels"][TOKEN] = json!(entry.token);
    f.old["Name"] = json!(format!("/{}", entry.backup()));
    let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
    let listener = UnixListener::bind(&socket).unwrap();
    let docker = Docker(&socket);
    let review = tokio::select! {
        ()=f.serve(listener)=>unreachable!(),
        reply=entry.restore_review(docker)=>reply.unwrap(),
    };
    std::fs::remove_file(&socket).unwrap();
    f.new["State"]["FinishedAt"] = json!("2026-12-30T05:14:18Z");
    let listener = UnixListener::bind(&socket).unwrap();
    tokio::select! {
        ()=f.serve(listener)=>unreachable!(),
        reply=entry.approve_restore("",docker,review)=>assert_eq!(reply,Err(CHANGED)),
    }
    std::fs::remove_file(socket).unwrap();
    assert!(f.changes.is_empty());
}

#[tokio::test]
async fn checks_all_secret_paths_and_limits_failed_lookups_without_hiding_risk() {
    for secrets in [true, false] {
        let mut f = Fixture::new(Phase::Stage);
        f.paths = (0..70)
            .map(|n| json!({"Path":format!("/config-{n:02}"),"Kind":1}))
            .collect();
        f.paths.push(json!({"Path":"/data/mounted","Kind":0}));
        if secrets {
            f.paths.push(json!({"Path":"/run/secrets/key","Kind":1}));
        }
        let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
        let listener = UnixListener::bind(&socket).unwrap();
        let old = f.old.clone();
        let result = tokio::select! {
            ()=f.serve(listener)=>unreachable!(),
            reply=files::check(Docker(&socket),&old)=>reply,
        };
        std::fs::remove_file(socket).unwrap();
        if secrets {
            assert!(result.unwrap_err().contains("Compose"));
            assert!(f.changes.is_empty());
        } else {
            let files = result.unwrap();
            assert_eq!(files.paths.len(), 10);
            assert_eq!(files.count, 70);
            assert_eq!(files.paths[0], "/config-00");
            assert_eq!(f.changes.len(), 64);
        }
    }
}

#[tokio::test]
async fn interrupted_restore_does_not_assume_a_missing_replacement_was_untouched() {
    let mut f = Fixture::new(Phase::Restore);
    f.entry.review.settings = "approved-while-both-existed".into();
    f.new = Value::Null;
    assert_eq!(f.resume(false).await, Err(CHANGED));
    assert!(f.changes.is_empty());
    assert_eq!(f.entry.phase, Phase::Failed);
    f.resume(true).await.unwrap();
    assert_eq!(f.old["State"]["Running"], true);
}

#[tokio::test]
async fn manually_restored_original_releases_the_failed_journal() {
    let mut f = Fixture::new(Phase::Failed);
    f.new = Value::Null;
    f.old["Name"] = json!("/test-app-1");
    assert_eq!(f.old["HostConfig"]["RestartPolicy"]["Name"], "no");
    f.old["State"] = json!({"Running":true,"Status":"running"});
    f.resume(false).await.unwrap();
    assert_eq!(f.old["HostConfig"]["RestartPolicy"], f.entry.restart);
    assert_eq!(f.changes, ["old update"]);
}

#[tokio::test]
async fn compose_down_releases_every_journal_after_stage() {
    for phase in [
        Phase::Swap,
        Phase::Starting,
        Phase::Failed,
        Phase::Restore,
        Phase::Restart,
        Phase::Commit,
    ] {
        let mut f = Fixture::new(phase);
        f.old = Value::Null;
        f.new = Value::Null;
        f.entry.review.settings = "approved".into();
        assert_eq!(f.resume(false).await, Ok(()), "{phase:?}");
        assert!(f.changes.is_empty());
    }
}

#[tokio::test]
async fn a_missing_replacement_after_possible_writes_needs_approval() {
    for phase in [Phase::Starting, Phase::Commit] {
        let mut f = Fixture::new(phase);
        f.new = Value::Null;
        if phase == Phase::Commit {
            f.old["Name"] = json!("/test-app-1");
        }
        assert_eq!(f.resume(false).await, Err(RESTORE), "{phase:?}");
        assert_eq!(f.entry.phase, Phase::Failed);
        assert!(f.changes.is_empty());
        f.resume(true).await.unwrap();
        assert_eq!(f.old["State"]["Running"], true);
    }
}

#[tokio::test]
async fn a_different_daemon_cannot_clear_the_journal() {
    let mut f = Fixture::new(Phase::Failed);
    f.daemon = "other".into();
    f.old = Value::Null;
    f.new = Value::Null;
    assert!(f.resume(false).await.is_err());
    assert!(f.changes.is_empty());
    f.daemon = "original".into();
    f.resume(false).await.unwrap();
}

#[tokio::test]
async fn a_manually_started_backup_gets_its_name_and_policy_back() {
    let mut f = Fixture::new(Phase::Failed);
    f.new = Value::Null;
    f.old["State"] = json!({"Running":true,"Status":"running"});
    f.resume(false).await.unwrap();
    assert_eq!(f.old["Name"], "/test-app-1");
    assert_eq!(f.old["HostConfig"]["RestartPolicy"], f.entry.restart);
    assert_eq!(f.changes, ["old rename?name=test-app-1", "old update"]);
}

#[tokio::test]
async fn a_confirmed_restore_that_exits_does_not_repeat_forever() {
    let mut f = Fixture::new(Phase::Restart);
    f.exits = true;
    f.new = Value::Null;
    assert!(f.resume(false).await.is_err());
    assert_eq!(f.changes.last().unwrap(), "old start");
}

#[tokio::test]
async fn failed_commit_restart_cannot_delete_the_backup_on_a_later_pass() {
    for manual in [true, false] {
        let mut f = Fixture::new(Phase::Commit);
        f.unhealthy = true;
        if manual {
            f.new["State"] = json!({"Running":true,"Status":"running","StartedAt":"2026-12-30T06:00:00Z","Health":{"Status":"unhealthy"}});
            f.new["HostConfig"]["RestartPolicy"] = f.entry.restart.clone();
        } else {
            f.new["State"] = json!({"Running":false,"Status":"exited"});
        }
        let _ = f.resume(false).await;
        let _ = f.resume(false).await;
        assert_eq!(f.old["State"]["Running"], false);
        assert_eq!(f.new["State"]["Running"], false);
        assert_eq!(f.entry.phase, Phase::Failed);
        assert_eq!(
            f.changes.iter().filter(|s| *s == "new start").count(),
            usize::from(!manual)
        );
    }
}

#[tokio::test]
async fn runtime_uploads_are_listed_without_requiring_confirmation() {
    let mut f = Fixture::new(Phase::Stage);
    f.runtime = true;
    f.paths = [
        "/photos/a.jpg",
        "/data/file",
        "/var/tmp/db",
        "/run/pid",
        "/tmp/x",
        "/var/run/y",
        "/dev/log",
        "/tmpfiles/item",
    ]
    .into_iter()
    .map(|p| json!({"Kind":1,"Path":p}))
    .collect();
    let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
    let listener = UnixListener::bind(&socket).unwrap();
    let old = f.old.clone();
    let result = tokio::select! {
        ()=f.serve(listener)=>unreachable!(),
        reply=files::check(Docker(&socket),&old)=>reply.unwrap(),
    };
    std::fs::remove_file(socket).unwrap();
    assert_eq!(result.count, 0);
    assert!(!result.fingerprint.is_empty());
    assert_eq!(
        serde_json::to_value(result).unwrap()["runtime"],
        json!({"count":2,"paths":["/photos/a.jpg","/tmpfiles/item"]})
    );
}

#[tokio::test]
async fn a_new_process_during_tagging_does_not_inherit_the_health_check() {
    let mut f = Fixture::new(Phase::Commit);
    f.restart_on_tag = true;
    assert_eq!(f.resume(false).await, Err(RESTORE));
    assert_eq!(f.entry.phase, Phase::Failed);
    assert_eq!(f.old["State"]["Running"], false);
    assert_eq!(f.new["State"]["Running"], false);
    assert_eq!(f.tag, f.entry.review.target);
    f.resume(true).await.unwrap();
    assert_eq!(f.tag, f.entry.review.previous);
    assert_eq!(f.old["State"]["Running"], true);
}

#[tokio::test]
async fn commit_without_a_backup_keeps_the_only_copy_and_its_restart_policy() {
    let mut f = Fixture::new(Phase::Commit);
    f.old = Value::Null;
    f.new["State"] = json!({"Running":false,"Status":"exited"});
    f.resume(false).await.unwrap();
    assert_eq!(f.new["HostConfig"]["RestartPolicy"], f.entry.restart);
    assert_eq!(f.changes, ["new start", "new update"]);
}

#[tokio::test]
async fn a_restart_loop_during_commit_stops_for_approved_restoration() {
    for phase in [Phase::Starting, Phase::Commit] {
        let mut f = Fixture::new(phase);
        f.new["State"] = json!({"Status":"restarting","Running":true,"Restarting":true});
        f.new["HostConfig"]["RestartPolicy"] = f.entry.restart.clone();
        assert_eq!(f.resume(false).await, Err(RESTORE));
        assert_eq!(f.entry.phase, Phase::Failed);
        assert_eq!(f.changes, ["new update", "new stop"]);
        assert_eq!(f.old["State"]["Running"], false);
        assert_eq!(f.new["State"]["Running"], false);
    }
}

#[tokio::test]
async fn recovery_stays_active_between_updates_even_without_reports() {
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(25), recover_updates())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn a_new_upload_during_review_or_shutdown_prevents_replacement() {
    for during_stop in [false, true] {
        let mut f = Fixture::new(Phase::Stage);
        let mut entry = Fixture::new(Phase::Stage).entry;
        f.new = Value::Null;
        f.runtime = true;
        f.upload_on_stop = during_stop;
        if !during_stop {
            f.paths.push(json!({"Path":"/photo.jpg","Kind":1}));
        }
        let old = f.old.clone();
        let plan =
            definition::plan(&old, &image('a', "1"), &image('b', "2"), "app:stable").unwrap();
        let dir = crate::test_support::Sandbox::new();
        let file = dir.path("journal");
        let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
        let listener = UnixListener::bind(&socket).unwrap();
        tokio::select! {
            ()=f.serve(listener)=>unreachable!(),
            reply=entry.swap(&file,Docker(&socket),&old,plan,||Ok(()))=>assert_eq!(reply,Err("Files changed in the container. Review the update again.")),
        }
        std::fs::remove_file(socket).unwrap();
        assert_eq!(f.old["State"]["Running"], !during_stop);
        assert_eq!(f.new["State"]["Status"], "created");
        f.entry = Journal::load(&file).unwrap().unwrap();
        f.resume(false).await.unwrap();
        assert_eq!(f.old["State"]["Running"], true);
        assert!(f.new.is_null());
    }
}

#[tokio::test]
async fn an_interrupted_restore_does_not_repeat_the_completed_tag_change() {
    let mut f = Fixture::new(Phase::Failed);
    f.entry.moving_tag = true;
    f.tag = f.entry.review.target.clone();
    f.interrupt_retag = true;
    assert!(f.resume(true).await.is_err());
    assert_eq!(f.entry.phase, Phase::Restore);
    assert_eq!(f.tag, f.entry.review.previous);
    assert_eq!(f.changes, ["restore tag"]);
    f.resume(false).await.unwrap();
    assert_eq!(f.old["State"]["Running"], true);
    assert!(f.new.is_null());
}

#[tokio::test]
async fn restore_leaves_unrelated_or_unrecorded_tags_alone() {
    let mut f = Fixture::new(Phase::Failed);
    let target = f.entry.review.target.clone();
    let original = f.entry.tagged.clone();
    let elsewhere = format!("sha256:{}", "c".repeat(64));
    for (moved, previous, current) in [
        (false, original.clone(), target.clone()),
        (true, None, target.clone()),
        (true, original, elsewhere),
    ] {
        f = Fixture::new(Phase::Failed);
        f.entry.moving_tag = moved;
        f.entry.tagged = previous;
        f.tag = current.clone();
        f.resume(true).await.unwrap();
        assert_eq!(f.tag, current);
        assert!(!f.changes.iter().any(|s| s == "restore tag"));
    }
}

#[tokio::test]
async fn changing_an_upload_beyond_the_first_ten_invalidates_the_review() {
    let mut f = Fixture::new(Phase::Stage);
    f.runtime = true;
    f.paths = (0..10)
        .map(|i| json!({"Kind":1,"Path":format!("/photo-{i}")}))
        .collect();
    let old = f.old.clone();
    let mut reviews = vec![];
    for name in ["/z1", "/z1", "/z2"] {
        f.paths.truncate(10);
        f.paths.push(json!({"Path":name,"Kind":1}));
        let socket = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
        let listener = UnixListener::bind(&socket).unwrap();
        reviews.push(tokio::select! {
            ()=f.serve(listener)=>unreachable!(),
            reply=files::check(Docker(&socket),&old)=>reply.unwrap(),
        });
        std::fs::remove_file(socket).unwrap();
    }
    assert_eq!(reviews[0], reviews[1]);
    assert_eq!(reviews[0].runtime, reviews[2].runtime);
    assert_ne!(reviews[0].fingerprint, reviews[2].fingerprint);
}

#[test]
fn cleanup_keeps_the_recorded_images_even_if_a_container_disappears() {
    let dir = crate::test_support::Sandbox::new();
    let file = dir.path("service.json");
    let mut entry = Fixture::new(Phase::Failed).entry;
    entry.moving_tag = true;
    entry.record(&file, Phase::Restore).unwrap();
    let protected = held_images_at(&file).unwrap();
    assert!(protected.contains(&entry.review.previous));
    assert!(protected.contains(&entry.review.target));
    entry.moving_tag = false;
    entry.tagged = Some("other".into());
    entry.record(&file, Phase::Failed).unwrap();
    assert_eq!(
        held_images_at(&file).unwrap(),
        [
            entry.review.previous.clone(),
            entry.review.target.clone(),
            "other".into()
        ]
    );
    entry.clear(&file).unwrap();
    assert!(held_images_at(&file).unwrap().is_empty());
    std::fs::write(&file, b"invalid").unwrap();
    assert!(held_images_at(&file).is_err());
}
