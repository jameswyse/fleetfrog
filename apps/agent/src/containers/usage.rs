use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde_json::Value;

use super::{Inventory, get};

pub(super) const LAYERS: &str = "/system/df?verbose=1&type=image&type=container";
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

pub(super) fn measure(inventory: &mut Inventory, data: &Value, volume_data: &Value) {
    let images = rows(data, "Image", "Id");
    let ids: HashSet<_> = inventory
        .images
        .iter()
        .map(|image| image.id.as_str())
        .collect();
    if ids.len() == images.len() && ids.iter().all(|id| images.contains_key(id)) {
        inventory.image_bytes = data["ImageUsage"]["TotalSize"]
            .as_u64()
            .or_else(|| data["LayersSize"].as_u64());
    }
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
    fn the_daemon_total_requires_the_same_images_and_volume_incarnation() {
        let mut inventory: Inventory = serde_json::from_value(json!({
            "containers":[], "networks":[], "images":[{"id":"a","created":1,"size":100},{"id":"b","created":1,"size":80}],
            "volumes":[{"name":"db","driver":"local","createdAt":"first"}]
        })).unwrap();
        let mut data = json!({"ImageUsage":{"TotalSize":120,"Items":[{"Id":"b"},{"Id":"new"}]},
            "VolumeUsage":{"Items":[{"Name":"db","CreatedAt":"other","UsageData":{"Size":42}}]}});
        measure(&mut inventory, &data, &data);
        assert_eq!(inventory.image_bytes, None);
        assert_eq!(inventory.volumes[0].size, None);
        data["ImageUsage"]["Items"][1]["Id"] = json!("a");
        data["VolumeUsage"]["Items"][0]["CreatedAt"] = json!("first");
        measure(&mut inventory, &data, &data);
        assert_eq!(inventory.image_bytes, Some(120));
        assert_eq!(inventory.volumes[0].size, Some(42));
    }
}
