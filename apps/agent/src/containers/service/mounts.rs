use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use super::{INCOMPLETE, Result, array, object, text};

const UNSUPPORTED: &str = "FleetFrog can't reproduce the mounts on this service.";
const NEW_VOLUME: &str =
    "The new image needs a volume the service doesn't have. Update it on the machine.";
const CHANGED: &str = "Docker attached different storage. The original service is still running.";

fn resolved(container: &Value) -> Result<BTreeMap<&str, &Value>> {
    let mut result = BTreeMap::new();
    for mount in container["Mounts"].as_array().ok_or(INCOMPLETE)? {
        let path = text(&mount["Destination"])?;
        if !path.starts_with('/') || result.insert(path, mount).is_some() {
            return Err(UNSUPPORTED);
        }
        match text(&mount["Type"])? {
            "volume" => {
                text(&mount["Name"])?;
                text(&mount["Driver"])?;
            }
            "bind" => {
                text(&mount["Source"])?;
            }
            _ => return Err(UNSUPPORTED),
        }
        mount["RW"].as_bool().ok_or(INCOMPLETE)?;
    }
    Ok(result)
}

pub(super) fn prepare(container: &Value, host: &mut Value, volumes: &Value) -> Result<Vec<String>> {
    let mut remaining = resolved(container)?;
    if !volumes.is_null()
        && object(volumes)?
            .keys()
            .any(|target| !remaining.contains_key(target.as_str()))
    {
        return Err(NEW_VOLUME);
    }
    let mut names = BTreeSet::new();
    for (target, mount) in &remaining {
        let source = if mount["Type"] == "volume" {
            text(&mount["Name"])?
        } else {
            "Bind mount"
        };
        let access = if mount["RW"] == true { "rw" } else { "ro" };
        names.insert(format!("{source} → {target} ({access})"));
    }
    let mut binds = Vec::new();
    for raw in array(&host["Binds"])? {
        let parts: Vec<_> = text(raw)?.split(':').collect();
        let (source, target, options) = match parts.as_slice() {
            [target] => ("", *target, ""),
            [source, target] => (*source, *target, ""),
            [source, target, options] => (*source, *target, *options),
            _ => return Err(UNSUPPORTED),
        };
        let mount = remaining.remove(target).ok_or(UNSUPPORTED)?;
        if mount["Type"] == "bind" {
            if mount["Source"] != source || options.split(',').any(|o| matches!(o, "z" | "Z")) {
                return Err(UNSUPPORTED);
            }
            binds.push(raw.clone());
        } else {
            if !source.is_empty() && mount["Name"] != source {
                return Err(UNSUPPORTED);
            }
            binds.push(volume(mount)?);
        }
    }
    if let Some(mounts) = host.get_mut("Mounts").and_then(Value::as_array_mut) {
        for spec in mounts {
            let target = text(&spec["Target"])?;
            let mount = remaining.remove(target).ok_or(UNSUPPORTED)?;
            if mount["Type"] != spec["Type"] {
                return Err(UNSUPPORTED);
            }
            if spec["Type"] == "volume" {
                if spec["Source"].as_str().is_some_and(|s| !s.is_empty())
                    && spec["Source"] != mount["Name"]
                {
                    return Err(UNSUPPORTED);
                }
                spec["Source"] = mount["Name"].clone();
                if !spec["VolumeOptions"].is_null() {
                    object(&spec["VolumeOptions"])?;
                }
                spec["VolumeOptions"]["NoCopy"] = json!(true);
            } else if spec["Source"] != mount["Source"] {
                return Err(UNSUPPORTED);
            }
        }
    } else if !host["Mounts"].is_null() {
        return Err(INCOMPLETE);
    }
    for mount in remaining.into_values() {
        if mount["Type"] != "volume" {
            return Err(UNSUPPORTED);
        }
        binds.push(volume(mount)?);
    }
    if !binds.is_empty() {
        host["Binds"] = Value::Array(binds);
    }
    Ok(names.into_iter().collect())
}

fn volume(mount: &Value) -> Result<Value> {
    let source = text(&mount["Name"])?;
    let target = text(&mount["Destination"])?;
    if source.contains([':', '/'])
        || target.contains(':')
        || mount["Mode"].as_str().is_some_and(|mode| {
            mode.split(',')
                .any(|part| !matches!(part, "" | "ro" | "rw" | "nocopy"))
        })
    {
        return Err(UNSUPPORTED);
    }
    let access = if mount["RW"] == true { "rw" } else { "ro" };
    Ok(json!(format!("{source}:{target}:{access},nocopy")))
}

pub(super) fn verify(original: &Value, staged: &Value) -> Result<()> {
    let before = resolved(original)?;
    let mut after = resolved(staged)?;
    for (target, old) in before {
        let new = after.remove(target).ok_or(CHANGED)?;
        if ["Type", "Name", "Driver", "Source", "RW", "Propagation"]
            .iter()
            .any(|key| old[*key] != new[*key])
        {
            return Err(CHANGED);
        }
    }
    if !after.is_empty() {
        return Err(CHANGED);
    }
    Ok(())
}
