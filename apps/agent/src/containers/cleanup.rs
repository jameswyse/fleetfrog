use std::collections::HashSet;

use futures_util::{StreamExt, stream};
use serde::{Deserialize, Serialize};

use super::{Container, Image, Network, Volume, control, get, list, request, socket};
use crate::audit::{self, AuditEntry};
use crate::policy::load_policy;
use crate::protocol::Tier;
use crate::time::Utc;

const CHANGED: &str = "The selection changed or is in use. Review the list again.";
const UNAVAILABLE: &str = "Couldn't check the selection. Check Docker on the machine.";
const PROTECTED: &str = "FleetFrog needs this item. Manage it on the machine.";

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Containers,
    Images,
    Networks,
    Volumes,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin: Option<super::usage::Origin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stopped_at: Option<String>,
    kind: Kind,
    id: String,
    name: String,
    detail: String,
    #[serde(deserialize_with = "Option::deserialize")]
    size: Option<u64>,
    #[serde(deserialize_with = "Option::deserialize")]
    created_at: Option<String>,
}

fn check_access() -> Result<(), &'static str> {
    if load_policy().is_ok_and(|p| p.allows(Tier::Containers) && p.allows(Tier::ContainerCleanup)) {
        Ok(())
    } else {
        Err("Turn on “Clean up containers” on the machine first.")
    }
}

pub(super) async fn stopped_times(socket: &str, containers: &mut [Container]) {
    let stopped = containers
        .iter_mut()
        .filter(|c| c.state == "exited" && !c.protected && c.replacement.is_none());
    stream::iter(stopped)
        .for_each_concurrent(6, |c| async move {
            c.stopped_at = control::stopped_at(socket, c, None).await.ok();
        })
        .await;
}

fn full_id(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn validate(items: &[Item]) -> Result<(), &'static str> {
    let mut seen = HashSet::new();
    if items.is_empty() {
        return Err(CHANGED);
    }
    for item in items {
        let id = item.id.as_str();
        if !seen.insert((item.kind, id))
            || match item.kind {
                Kind::Volumes => {
                    items.len() != 1
                        || item.name != id
                        || !id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                        || !id
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                }
                Kind::Images => !id.strip_prefix("sha256:").is_some_and(full_id),
                _ => !full_id(id),
            }
        {
            return Err(CHANGED);
        }
        if item.name.to_ascii_lowercase().contains("fleetfrog") {
            return Err(PROTECTED);
        }
    }
    Ok(())
}

fn used(item: &Item, containers: &[Container]) -> bool {
    containers.iter().any(|c| match item.kind {
        Kind::Containers => false,
        Kind::Images => c.image_id == item.id,
        Kind::Volumes => c.volumes.contains(&item.name),
        Kind::Networks => c.networks.contains(&item.name),
    })
}

fn matches_volume(item: &Item, volume: &Volume) -> bool {
    volume.name == item.id
        && volume.driver == "local"
        && volume.created_at == item.created_at
        && stable_creation_time(volume, Utc::now())
}

pub(super) fn stable_creation_time(volume: &Volume, now: Utc) -> bool {
    volume
        .created_at
        .as_deref()
        .and_then(Utc::parse)
        .is_some_and(|at| at.millis() > 0 && at.millis() < now.millis() - 1000)
}

async fn endpoint(path: &str, item: &Item) -> Result<String, &'static str> {
    let containers = list(path).await.map_err(|_| UNAVAILABLE)?;
    if used(item, &containers) {
        return Err(CHANGED);
    }
    let id = &item.id;
    match item.kind {
        Kind::Containers => {
            let c = containers.iter().find(|c| c.id == *id).ok_or(CHANGED)?;
            if c.replacement.is_some() {
                return Err(super::service::BUSY);
            }
            if c.protected {
                return Err(PROTECTED);
            }
            if c.name != item.name || c.image != item.detail || c.state != "exited" {
                return Err(CHANGED);
            }
            let stopped = control::stopped_at(path, c, item.size).await?;
            if item.stopped_at.as_ref() != Some(&stopped) {
                return Err(CHANGED);
            }
            Ok(format!("/containers/{id}"))
        }
        Kind::Images => {
            if super::service::held_images()?.contains(id) {
                return Err(super::service::BUSY);
            }
            let image = get::<Vec<Image>>(path, "/images/json")
                .await
                .map_err(|_| UNAVAILABLE)?
                .into_iter()
                .find(|image| image.id == *id)
                .ok_or(CHANGED)?;
            let tags = image.tags.as_deref().unwrap_or_default();
            if image.targeted(&super::updates::target_digests())
                || tags.len() > 1
                || tags.first().map(String::as_str).unwrap_or(&id[..19]) != item.name
                || Some(image.size) != item.size
            {
                return Err(CHANGED);
            }
            Ok(format!("/images/{id}?noprune=1"))
        }
        Kind::Networks => {
            let network: Network = get(path, &format!("/networks/{id}"))
                .await
                .map_err(|_| CHANGED)?;
            if network.id != *id
                || network.name != item.name
                || network.driver != "bridge"
                || network.name == "bridge"
            {
                return Err(CHANGED);
            }
            Ok(format!("/networks/{id}"))
        }
        Kind::Volumes => {
            let bytes = item.size.ok_or(UNAVAILABLE)?;
            let data = super::usage::read(path, super::usage::VOLUMES)
                .await
                .ok_or(UNAVAILABLE)?;
            if super::usage::volume_size(&data, id, item.created_at.as_deref()) != Some(bytes) {
                return Err(CHANGED);
            }
            let volume: Volume = get(path, &format!("/volumes/{id}"))
                .await
                .map_err(|_| CHANGED)?;
            if !matches_volume(item, &volume) {
                return Err(CHANGED);
            }
            Ok(format!("/volumes/{id}"))
        }
    }
}

pub(super) async fn apply(
    items: Vec<Item>,
    outcome: &mut control::Outcome,
) -> Result<(), &'static str> {
    check_access()?;
    validate(&items)?;
    let path = socket().await.map_err(|_| UNAVAILABLE)?;
    delete(&path, items, outcome, check_access).await
}

async fn delete(
    path: &str,
    items: Vec<Item>,
    outcome: &mut control::Outcome,
    access: fn() -> Result<(), &'static str>,
) -> Result<(), &'static str> {
    for item in items {
        let target = endpoint(path, &item).await?;
        access()?;
        audit::write(AuditEntry::ContainerDeletion {
            kind: item.kind,
            id: item.id,
        });
        let status = delete_status(path, &target, outcome).await?;
        match (item.kind, status) {
            (Kind::Images, 200) | (_, 204) => outcome.changed.push(item.name),
            _ => return Err("Docker couldn't delete the item. Check whether it's still in use."),
        }
    }
    Ok(())
}

async fn delete_status(
    path: &str,
    target: &str,
    outcome: &mut control::Outcome,
) -> Result<u16, &'static str> {
    outcome.unconfirmed = Some(1);
    let response = request(path, "DELETE", target)
        .await
        .map_err(|_| "Docker didn't reply. Check what was deleted before trying again.")?;
    outcome.unconfirmed = None;
    Ok(response.status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    fn volume() -> Item {
        Item {
            kind: Kind::Volumes,
            id: "db".into(),
            name: "db".into(),
            detail: "local".into(),
            size: None,
            origin: None,
            stopped_at: None,
            created_at: Some("2025-03-02T00:00:00Z".into()),
        }
    }

    #[test]
    fn rejects_ambiguous_or_mixed_volume_requests() {
        for name in ["../db", "db?force=1", "db/other", "", "db%2Fother"] {
            let item = Item {
                name: name.into(),
                id: name.into(),
                ..volume()
            };
            assert_eq!(validate(&[item]), Err(CHANGED));
        }
        let network = Item {
            kind: Kind::Networks,
            id: "1".repeat(64),
            name: "test".into(),
            ..volume()
        };
        assert_eq!(validate(&[network.clone(), volume()]), Err(CHANGED));
        assert_eq!(validate(&[network.clone(), network]), Err(CHANGED));
        let item = Item {
            name: "fleetfrog_db".into(),
            id: "fleetfrog_db".into(),
            ..volume()
        };
        assert_eq!(validate(&[item]), Err(PROTECTED));
    }

    #[test]
    fn does_not_offer_a_volume_created_in_the_current_second() {
        let created_at = volume().created_at;
        let at = Utc::parse(created_at.as_ref().unwrap()).unwrap();
        let volume = Volume {
            size: None,
            name: "db".into(),
            driver: "local".into(),
            created_at,
        };
        assert!(!stable_creation_time(
            &volume,
            Utc::from_millis(at.millis() + 999)
        ));
        assert!(stable_creation_time(
            &volume,
            Utc::from_millis(at.millis() + 1100)
        ));
    }

    async fn docker(
        items: Vec<Item>,
        requests: Vec<(String, serde_json::Value)>,
    ) -> (Result<(), &'static str>, Vec<String>) {
        let path = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        let server = tokio::spawn(async move {
            for (expected, body) in requests {
                let (stream, _) = listener.accept().await.unwrap();
                let mut conn = BufReader::new(stream);
                let mut line = String::new();
                conn.read_line(&mut line).await.unwrap();
                assert_eq!(line, format!("{expected} HTTP/1.1\r\n"));
                let (status, text) = if body.is_null() {
                    ("204 No Content", String::new())
                } else {
                    ("200 OK", body.to_string())
                };
                conn.write_all(
                    format!(
                        "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n{text}",
                        text.len()
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            }
        });
        let mut outcome = control::Outcome::default();
        let result = delete(&path, items, &mut outcome, || Ok(())).await;
        assert_eq!(outcome.unconfirmed, None);
        if result == Err(PROTECTED) {
            server.abort();
        } else {
            tokio::time::timeout(std::time::Duration::from_secs(5), server)
                .await
                .unwrap()
                .unwrap();
        }
        std::fs::remove_file(path).unwrap();
        (result, outcome.changed)
    }

    #[tokio::test]
    async fn a_lost_reply_or_time_limit_leaves_only_the_pending_delete_unconfirmed() {
        for stall in [false, true] {
            let path = format!("/tmp/ff-{}", crate::actions::trash::random_uuid());
            let listener = tokio::net::UnixListener::bind(&path).unwrap();
            let server = async {
                let (stream, _) = listener.accept().await.unwrap();
                let mut conn = BufReader::new(stream);
                let mut line = String::new();
                conn.read_line(&mut line).await.unwrap();
                assert_eq!(line, "DELETE /volumes/db HTTP/1.1\r\n");
                if stall {
                    tokio::time::pause();
                    tokio::time::advance(std::time::Duration::from_secs(81)).await;
                    return Some(conn);
                }
                None
            };
            let action = control::timed(async |outcome| {
                tokio::time::pause();
                tokio::time::advance(std::time::Duration::from_secs(10)).await;
                tokio::time::resume();
                delete_status(&path, "/volumes/db", outcome)
                    .await
                    .map(|_| ())
            });
            let (outcome, _) = tokio::join!(action, server);
            std::fs::remove_file(path).unwrap();
            let result = serde_json::to_value(outcome).unwrap();
            assert_eq!(result["unconfirmed"], 1);
            assert_eq!(result["changed"], json!([]));
            assert!(result["problem"].as_str().unwrap().contains(if stall {
                "too long"
            } else {
                "didn't reply"
            }));
        }
    }

    #[tokio::test]
    async fn checks_every_reference_again_before_deleting_without_force() {
        let image = Item {
            kind: Kind::Images,
            id: format!("sha256:{}", "a".repeat(64)),
            name: "worker:1".into(),
            size: Some(40),
            origin: None,
            stopped_at: None,
            created_at: None,
            detail: String::new(),
        };
        let network = Item {
            kind: Kind::Networks,
            id: "b".repeat(64),
            name: "demo".into(),
            ..volume()
        };
        let list = "GET /containers/json?all=1".to_string();
        let worker = json!({
            "Id":"c","Names":["/worker"],"State":"exited","Image":"test","ImageID":"i",
            "Created":1,"Status":"Exited","NetworkSettings":{"Networks":{"demo":{}}}
        });
        let unused = json!({"Id":image.id,"RepoTags":["worker:1"],"Created":1,"Size":40});
        let requests = vec![
            (list.clone(), json!([])),
            ("GET /images/json".into(), json!([unused])),
            (format!("DELETE /images/{}?noprune=1", image.id), json!([])),
            (list, json!([worker])),
        ];
        let (result, changed) = docker(vec![image, network], requests).await;
        assert_eq!(result, Err(CHANGED));
        assert_eq!(changed, ["worker:1"]);
    }

    #[tokio::test]
    async fn refuses_a_replacement_volume_and_deletes_only_the_reviewed_volume() {
        let list = ("GET /containers/json?all=1".into(), json!([]));
        assert_eq!(
            docker(vec![volume()], vec![list]).await,
            (Err(UNAVAILABLE), vec![])
        );
        for same in [false, true] {
            let mut requests = vec![
                ("GET /containers/json?all=1".into(), json!([])),
                (
                    format!("GET {}", super::super::usage::VOLUMES),
                    json!({"Volumes":[{"Name":"db","CreatedAt":volume().created_at,"UsageData":{"Size":20}}]}),
                ),
                (
                    "GET /volumes/db".into(),
                    json!({"Name":"db","Driver":"local","CreatedAt":if same{"2025-03-02T00:00:00Z"}else{"2025-04-02T00:00:00Z"}}),
                ),
            ];
            if same {
                requests.push(("DELETE /volumes/db".into(), json!(null)));
            }
            let (result, changed) = docker(
                vec![Item {
                    size: Some(20),
                    ..volume()
                }],
                requests,
            )
            .await;
            assert_eq!(result, if same { Ok(()) } else { Err(CHANGED) });
            assert_eq!(changed.len(), usize::from(same));
        }
    }

    #[tokio::test]
    async fn refuses_a_restarted_container_or_protected_database_at_the_final_check() {
        let container = Item {
            kind: Kind::Containers,
            id: "a".repeat(64),
            name: "app".into(),
            detail: "worker".into(),
            size: None,
            origin: None,
            stopped_at: None,
            created_at: None,
        };
        let summary = json!({
            "Id":container.id,"Names":["/app"],"State":"exited",
            "Image":"worker","ImageID":"i","Created":1,"Status":"Exited"
        });
        for (env, status) in [
            (vec![], "running"),
            (vec!["POSTGRES_DB=fleetfrog"], "exited"),
        ] {
            let current = json!({
                "Id":container.id,"Name":"/app","Config":{"Env":env},
                "HostConfig":{"AutoRemove":false},"State":{"Status":status}
            });
            let requests = vec![
                ("GET /containers/json?all=1".into(), json!([summary])),
                (format!("GET /containers/{}/json", container.id), current),
            ];
            let (result, changed) = docker(vec![container.clone()], requests).await;
            if result != Err(PROTECTED) {
                let expected = if status == "running" {
                    "The containers changed. Check the list and try again."
                } else {
                    "FleetFrog needs this container. Manage it on the machine."
                };
                assert_eq!(result, Err(expected));
            }
            assert!(changed.is_empty());
        }
    }

    #[tokio::test]
    async fn a_second_exit_or_changed_volume_size_invalidates_the_selection() {
        let item = Item {
            kind: Kind::Containers,
            id: "a".repeat(64),
            name: "app".into(),
            detail: "worker".into(),
            size: Some(10),
            created_at: None,
            origin: None,
            stopped_at: Some("first".into()),
        };
        let summary = json!({"Id":item.id,"Names":["/app"],"State":"exited","Image":"worker","ImageID":"i","Created":1,"Status":"Exited"});
        let current = json!({"Id":item.id,"Name":"/app","Config":{},"HostConfig":{"AutoRemove":false},"State":{"Status":"exited","FinishedAt":"second"},"SizeRw":10});
        let requests = vec![
            ("GET /containers/json?all=1".into(), json!([summary])),
            (format!("GET /containers/{}/json?size=1", item.id), current),
        ];
        assert_eq!(docker(vec![item], requests).await, (Err(CHANGED), vec![]));
        let item = Item {
            size: Some(9),
            ..volume()
        };
        let requests = vec![
            ("GET /containers/json?all=1".into(), json!([])),
            (
                format!("GET {}", super::super::usage::VOLUMES),
                json!({"Volumes":[{"Name":"db","CreatedAt":item.created_at,"UsageData":{"Size":10}}]}),
            ),
        ];
        assert_eq!(docker(vec![item], requests).await, (Err(CHANGED), vec![]));
    }
}
