use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde_json::Value;

use super::{Image, Inventory, get};
use serde::{Deserialize, Serialize};

pub(super) const CONTAINERS: &str = "/system/df?verbose=1&type=container";
pub(super) const IDENTITIES: &str = "/images/json?manifests=1&identity=1";
pub(super) const IMAGES: &str = "/system/df?verbose=1&type=image";
pub(super) const VOLUMES: &str = "/system/df?verbose=1&type=volume";

pub(super) async fn read(socket: &str, path: &str) -> Option<Value> {
    tokio::time::timeout(Duration::from_secs(3), get(socket, path))
        .await
        .ok()?
        .ok()
}

fn rows<'a>(data: &'a Value, kind: &str, key: &str) -> HashMap<&'a str, &'a Value> {
    data[format!("{kind}Usage")]["Items"]
        .as_array()
        .or_else(|| data[format!("{kind}s")].as_array())
        .into_iter()
        .flatten()
        .filter_map(|item| Some((item[key].as_str()?, item)))
        .collect()
}

pub(super) fn volume_size(data: &Value, name: &str, created: Option<&str>) -> Option<u64> {
    volume_bytes(rows(data, "Volume", "Name").get(name)?, created)
}

fn volume_bytes(row: &Value, created: Option<&str>) -> Option<u64> {
    if row["CreatedAt"].as_str() != created {
        return None;
    }
    row["UsageData"]["Size"].as_u64()
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Origin {
    Built,
    Registry,
}

fn origin(image: &Value) -> Option<Origin> {
    let mut registry = false;
    for manifest in image["Manifests"].as_array()? {
        if manifest["Kind"] != "image" || manifest["Available"] != true {
            continue;
        }
        let identity = &manifest["ImageData"]["Identity"];
        if identity["Build"]
            .as_array()
            .is_some_and(|builds| !builds.is_empty())
        {
            return Some(Origin::Built);
        }
        if !identity["Pull"].as_array()?.iter().any(|pull| {
            pull["Repository"]
                .as_str()
                .is_some_and(|repo| !repo.trim().is_empty())
        }) {
            return None;
        }
        registry = true;
    }
    registry.then_some(Origin::Registry)
}

#[derive(Default)]
pub(super) struct ImageCache {
    socket: String,
    origins: HashMap<String, Option<Origin>>,
    measured: Option<(HashSet<String>, u64)>,
}

impl ImageCache {
    pub(super) async fn update(&mut self, socket: &str, inventory: &mut Inventory, legacy: &Value) {
        if self.socket != socket {
            *self = Self {
                socket: socket.to_owned(),
                ..Self::default()
            };
        }
        let ids: HashSet<_> = inventory
            .images
            .iter()
            .map(|image| image.id.clone())
            .collect();
        self.origins.retain(|id, _| ids.contains(id));
        let (bytes, ()) = tokio::join!(
            total(socket, ids, legacy, &mut self.measured),
            identify(socket, &mut inventory.images, &mut self.origins),
        );
        inventory.image_bytes = bytes;
    }
}

async fn identify(socket: &str, images: &mut [Image], cache: &mut HashMap<String, Option<Origin>>) {
    if images.iter().any(|image| !cache.contains_key(&image.id))
        && let Some(data) = read(socket, IDENTITIES).await
        && let Some(rows) = data.as_array()
    {
        for row in rows {
            if let Some(id) = row["Id"].as_str() {
                cache.insert(id.to_owned(), origin(row));
            }
        }
    }
    for image in images {
        image.origin = cache.get(&image.id).copied().flatten();
    }
}

async fn total(
    socket: &str,
    ids: HashSet<String>,
    legacy: &Value,
    measured: &mut Option<(HashSet<String>, u64)>,
) -> Option<u64> {
    if let Some((previous, bytes)) = measured
        && *previous == ids
    {
        return Some(*bytes);
    }
    let bytes = if legacy["Images"].is_array()
        && let Some(bytes) = image_bytes(&ids, legacy)
    {
        bytes
    } else {
        let data = tokio::time::timeout(Duration::from_secs(10), get::<Value>(socket, IMAGES))
            .await
            .ok()?
            .ok()?;
        image_bytes(&ids, &data)?
    };
    *measured = Some((ids, bytes));
    Some(bytes)
}

fn image_bytes(ids: &HashSet<String>, data: &Value) -> Option<u64> {
    let images = rows(data, "Image", "Id");
    if ids.len() != images.len() || !ids.iter().all(|id| images.contains_key(id.as_str())) {
        return None;
    }
    if ids.is_empty()
        && data["ImageUsage"]
            .as_object()
            .is_some_and(|usage| usage.is_empty())
    {
        return Some(0);
    }
    data["ImageUsage"]["TotalSize"]
        .as_u64()
        .or_else(|| data["LayersSize"].as_u64())
}

pub(super) fn measure(inventory: &mut Inventory, data: &Value, volume_data: &Value) {
    let containers = rows(data, "Container", "Id");
    for c in &mut inventory.containers {
        c.size = containers
            .get(c.id.as_str())
            .and_then(|row| row.get("SizeRw").map_or(Some(0), Value::as_u64));
    }
    let volumes = rows(volume_data, "Volume", "Name");
    for volume in &mut inventory.volumes {
        volume.size = volumes
            .get(volume.name.as_str())
            .and_then(|row| volume_bytes(row, volume.created_at.as_deref()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_confirmed_empty_report_means_zero() {
        let ids = HashSet::new();
        assert_eq!(image_bytes(&ids, &json!({"ImageUsage":{}})), Some(0));
        assert_eq!(image_bytes(&ids, &json!({})), None);
        assert_eq!(
            image_bytes(&HashSet::from(["i".into()]), &json!({"ImageUsage":{}})),
            None
        );
    }

    #[test]
    fn a_registry_copy_requires_a_repository_for_every_available_platform_and_no_local_build() {
        let pulled = json!({"Kind":"image","Available":true,"ImageData":{"Identity":{"Pull":[{"Repository":"example/web"}]}}});
        let local = json!({"Kind":"image","Available":true,"ImageData":{"Identity":{"Build":[{"Ref":"local"}]}}});
        let unknown = json!({"Kind":"image","Available":true,"ImageData":{}});
        assert_eq!(
            origin(&json!({"Manifests":[pulled, local]})),
            Some(Origin::Built)
        );
        assert_eq!(origin(&json!({"Manifests":[pulled, unknown]})), None);
        assert_eq!(
            origin(&json!({"Manifests":[pulled, {"Kind":"attestation","Available":true}]})),
            Some(Origin::Registry)
        );
    }

    #[test]
    fn the_daemon_total_requires_the_same_images_and_volume_incarnation() {
        let mut inventory: Inventory = serde_json::from_value(json!({
            "containers":[], "networks":[], "images":[{"id":"a","created":1,"size":100},{"id":"b","created":1,"size":80}],
            "volumes":[{"name":"db","driver":"local","createdAt":"first"}]
        })).unwrap();
        let mut data = json!({"ImageUsage":{"TotalSize":120,"Items":[{"Id":"b"},{"Id":"new"}]},
            "VolumeUsage":{"Items":[{"Name":"db","CreatedAt":"other","UsageData":{"Size":42}}]}});
        measure(&mut inventory, &data, &data);
        let ids = HashSet::from(["a".into(), "b".into()]);
        assert_eq!(image_bytes(&ids, &data), None);
        assert_eq!(inventory.volumes[0].size, None);
        data["ImageUsage"]["Items"][1]["Id"] = json!("a");
        data["VolumeUsage"]["Items"][0]["CreatedAt"] = json!("first");
        measure(&mut inventory, &data, &data);
        assert_eq!(image_bytes(&ids, &data), Some(120));
        assert_eq!(inventory.volumes[0].size, Some(42));
    }
}
