use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use super::{CHANGED, IMAGE, INCOMPLETE, Object, Result, SOURCE, array, mounts, object, text};

const SETTINGS: &str =
    "Docker changed the service settings. The original service is still running.";
const NETWORK: &str = "FleetFrog can't reproduce the network settings on this service.";
const SHARED: &str = "This service shares mounts, links or a namespace with another container.";
const PLATFORM: &str = "Docker couldn't confirm a matching image for this platform.";
const MANAGED: &str = "Another tool manages this service. Update it there.";

pub(super) struct Definition {
    pub create: Value,
    pub restart: Value,
    pub changes: Vec<String>,
    pub volumes: Vec<String>,
}

fn environment(config: &Value) -> Result<BTreeMap<&str, &str>> {
    let mut result = BTreeMap::new();
    for entry in array(&config["Env"])? {
        let (name, value) = text(entry)?.split_once('=').ok_or(INCOMPLETE)?;
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            || result.insert(name, value).is_some()
        {
            return Err("Docker can't distinguish the environment overrides on this service.");
        }
    }
    Ok(result)
}

fn merged_env(
    running: &Value,
    old: &Value,
    new: &Value,
    changes: &mut BTreeSet<String>,
) -> Result<Value> {
    let mut env = environment(running)?;
    let previous = environment(old)?;
    if previous.keys().any(|key| !env.contains_key(key)) {
        return Err("An image environment variable was unset. Update this service with Compose.");
    }
    let next = environment(new)?;
    for key in previous.keys().chain(next.keys()) {
        if env.contains_key(key) && env.get(key) != previous.get(key) {
            continue;
        }
        if previous.get(key) != next.get(key) {
            changes.insert(format!("Env.{key}"));
        }
        match next.get(key) {
            Some(value) => {
                env.insert(*key, value);
            }
            None => {
                env.remove(key);
            }
        }
    }
    if env.is_empty() {
        return Ok(Value::Null);
    }
    Ok(json!(
        env.into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
    ))
}

fn map_or_empty(value: &Value) -> Result<Object> {
    if value.is_null() {
        Ok(Object::new())
    } else {
        object(value).cloned()
    }
}

fn merged_map(
    key: &str,
    running: &Value,
    old: &Value,
    new: &Value,
    changes: &mut BTreeSet<String>,
) -> Result<Value> {
    let mut result = map_or_empty(&running[key])?;
    let previous = map_or_empty(&old[key])?;
    let next = map_or_empty(&new[key])?;
    for field in previous.keys().chain(next.keys()) {
        if result.contains_key(field) && result.get(field) != previous.get(field) {
            continue;
        }
        if key == "Labels"
            && (field.starts_with("com.docker.compose.")
                || matches!(field.as_str(), SOURCE | super::TOKEN | super::PREVIOUS))
        {
            return Err(MANAGED);
        }
        if next.get(field) != previous.get(field) {
            changes.insert(format!("{key}.{field}"));
        }
        if let Some(value) = next.get(field) {
            result.insert(field.to_owned(), value.clone());
        } else {
            result.remove(field);
        }
    }
    if result.is_empty() && running[key].is_null() {
        return Ok(Value::Null);
    }
    Ok(Value::Object(result))
}

fn platform(image: &Value) -> Result<(&str, &str, &Value)> {
    Ok((
        text(&image["Os"])?,
        text(&image["Architecture"])?,
        &image["Variant"],
    ))
}

pub(super) fn manifest(image: &Value) -> Result<&str> {
    let (os, arch, variant) = platform(image)?;
    let mut ids = array(&image["Manifests"])?.iter().filter(|manifest| {
        let p = &manifest["ImageData"]["Platform"];
        manifest["Kind"] == "image"
            && manifest["Available"] == true
            && p["os"] == os
            && p["architecture"] == arch
            && &p["variant"] == variant
    });
    let id = text(&ids.next().ok_or(PLATFORM)?["ID"])?;
    if ids.next().is_some() {
        return Err(PLATFORM);
    }
    Ok(id)
}

fn compose_image<'a>(original: &Value, old: &Value, new: &'a Value) -> Result<&'a str> {
    let label = text(&original["Config"]["Labels"][IMAGE])?;
    if old["Id"] == label {
        return text(&new["Id"]);
    }
    if original["ImageManifestDescriptor"]["digest"] != label || manifest(old)? != label {
        return Err(CHANGED);
    }
    manifest(new)
}

fn networks(container: &Value) -> Result<Value> {
    let mut endpoints = object(&container["NetworkSettings"]["Networks"])?.clone();
    if endpoints.is_empty() {
        return Err(NETWORK);
    }
    let short = text(&container["Id"])?.get(..12).ok_or(INCOMPLETE)?;
    for endpoint in endpoints.values_mut() {
        text(&endpoint["NetworkID"])?;
        if !endpoint["IPAMConfig"].is_null() || !array(&endpoint["Links"])?.is_empty() {
            return Err(NETWORK);
        }
        if let Some(aliases) = endpoint.get_mut("Aliases").and_then(Value::as_array_mut) {
            aliases.retain(|alias| alias != short);
        }
        let fields = endpoint.as_object_mut().ok_or(NETWORK)?;
        for key in [
            "EndpointID",
            "Gateway",
            "IPAddress",
            "IPPrefixLen",
            "IPv6Gateway",
            "GlobalIPv6Address",
            "GlobalIPv6PrefixLen",
            "DNSNames",
        ] {
            fields.remove(key);
        }
    }
    Ok(Value::Object(endpoints))
}

pub(super) fn validate(container: &Value) -> Result<()> {
    let host = &container["HostConfig"];
    let config = &container["Config"];
    let labels = object(&config["Labels"])?;
    if container["State"]["Status"] != "running" || container["State"]["Restarting"] == true {
        return Err("Only a running Compose service can be updated.");
    }
    if host["AutoRemove"] != false {
        return Err("Docker would remove this container when it stops.");
    }
    if labels
        .keys()
        .any(|key| key.starts_with("com.docker.swarm."))
    {
        return Err(MANAGED);
    }
    if ["NetworkMode", "PidMode", "IpcMode"].iter().any(|k| {
        host[*k]
            .as_str()
            .is_some_and(|v| v.starts_with("container:"))
    }) || !array(&host["VolumesFrom"])?.is_empty()
        || !array(&host["Links"])?.is_empty()
    {
        return Err(SHARED);
    }
    if host["ContainerIDFile"]
        .as_str()
        .is_some_and(|p| !p.is_empty())
        || host["PublishAllPorts"] == true
        || host["Privileged"] == true
        || !map_or_empty(&host["Tmpfs"])?.is_empty()
        || config["MacAddress"].as_str().is_some_and(|m| !m.is_empty())
    {
        return Err("FleetFrog can't reproduce all the settings on this service.");
    }
    for bindings in map_or_empty(&host["PortBindings"])?.values() {
        if array(bindings)?.iter().any(|binding| {
            !binding["HostPort"]
                .as_str()
                .is_some_and(|port| port.parse::<u16>().is_ok_and(|n| n > 0))
        }) {
            return Err("This service uses a port assigned by Docker. Update it on the machine.");
        }
    }
    networks(container)?;
    mounts::prepare(container, &mut host.clone(), &config["Volumes"])?;
    environment(config)?;
    Ok(())
}

pub(super) fn plan(container: &Value, old: &Value, new: &Value, tag: &str) -> Result<Definition> {
    validate(container)?;
    if text(&container["Image"])? != text(&old["Id"])? {
        return Err(CHANGED);
    }
    if platform(old)? != platform(new)? {
        return Err(PLATFORM);
    }
    let label = compose_image(container, old, new)?;
    let old = &old["Config"];
    let next = &new["Config"];
    object(old)?;
    object(next)?;
    let running = &container["Config"];
    let mut create = running.clone();
    let mut changed = BTreeSet::new();
    let explicit_entrypoint = running["Entrypoint"] != old["Entrypoint"]
        || (array(&running["Cmd"])?.is_empty() && !array(&old["Cmd"])?.is_empty());
    for key in [
        "Entrypoint",
        "Cmd",
        "User",
        "WorkingDir",
        "Healthcheck",
        "StopSignal",
        "Shell",
        "ArgsEscaped",
    ] {
        if explicit_entrypoint && matches!(key, "Entrypoint" | "Cmd") {
            continue;
        }
        if (running[key] == old[key] || (running[key] == "" && old[key].is_null()))
            && old[key] != next[key]
        {
            changed.insert(key.to_owned());
            create[key] = next[key].clone();
        }
    }
    startup_window(&create)?;
    create["Env"] = merged_env(running, old, next, &mut changed)?;
    for key in ["Labels", "ExposedPorts"] {
        let value = merged_map(key, running, old, next, &mut changed)?;
        if !value.is_null() {
            create[key] = value;
        }
    }
    if create["Hostname"] == text(&container["Id"])?.get(..12).ok_or(INCOMPLETE)? {
        create["Hostname"] = json!("");
    }
    if crate::containers::updates::manager(
        &serde_json::from_value(create["Labels"].clone()).map_err(|_| MANAGED)?,
    )
    .is_some()
    {
        return Err(MANAGED);
    }
    create["Labels"][IMAGE] = json!(label);
    create["Labels"][SOURCE] = json!(tag);
    create["Image"] = new["Id"].clone();
    let mut host = container["HostConfig"].clone();
    let volumes = mounts::prepare(container, &mut host, &next["Volumes"])?;
    let restart = host["RestartPolicy"].clone();
    text(&restart["Name"])?;
    host["RestartPolicy"] = json!({"Name":"no","MaximumRetryCount":0});
    create["HostConfig"] = host;
    create["NetworkingConfig"] = json!({"EndpointsConfig":networks(container)?});
    Ok(Definition {
        create,
        restart,
        changes: changed.into_iter().collect(),
        volumes,
    })
}

impl Definition {
    pub(super) fn verify(&self, original: &Value, staged: &Value) -> Result<()> {
        if staged["State"]["Status"] != "created"
            || staged["State"]["Running"] != false
            || staged["Image"] != self.create["Image"]
        {
            return Err(SETTINGS);
        }
        mounts::verify(original, staged)?;
        if networks(staged)? != self.create["NetworkingConfig"]["EndpointsConfig"] {
            return Err(NETWORK);
        }
        let mut expected = self.create.clone();
        let fields = expected.as_object_mut().ok_or(INCOMPLETE)?;
        let mut host = fields.remove("HostConfig").ok_or(INCOMPLETE)?;
        fields.remove("NetworkingConfig");
        if host["OomKillDisable"].is_null() && staged["HostConfig"]["OomKillDisable"] == false {
            host["OomKillDisable"] = json!(false);
        }
        if expected["Hostname"] == "" {
            expected["Hostname"] = json!(text(&staged["Id"])?.get(..12).ok_or(INCOMPLETE)?);
        }
        for key in ["User", "WorkingDir", "StopSignal", "Entrypoint", "Cmd"] {
            if !expected[key].is_null() {
                continue;
            }
            match staged["Config"].get(key) {
                None => {
                    expected.as_object_mut().ok_or(INCOMPLETE)?.remove(key);
                }
                Some(value)
                    if match key {
                        "Entrypoint" | "Cmd" => value.as_array().is_some_and(Vec::is_empty),
                        _ => value == "",
                    } =>
                {
                    expected[key] = value.clone()
                }
                _ => (),
            }
        }
        if expected != staged["Config"] || host != staged["HostConfig"] {
            return Err(SETTINGS);
        }
        Ok(())
    }
}

pub(super) fn startup_window(config: &Value) -> Result<u64> {
    const LONG: &str = "Update this service with Compose. Its stop or health check timeout is too long for FleetFrog.";
    if !config["StopTimeout"].is_null() && config["StopTimeout"].as_u64().is_none_or(|s| s > 90) {
        return Err(LONG);
    }
    let health = &config["Healthcheck"];
    if health["Test"][0].is_null() || health["Test"][0] == "NONE" {
        return Ok(90);
    }
    let seconds = |key: &str, default| match health[key].as_u64() {
        None | Some(0) => default,
        Some(ns) => ns.div_ceil(1_000_000_000),
    };
    let retries = health["Retries"].as_u64().filter(|n| *n > 0).unwrap_or(3);
    let attempts = retries
        .saturating_add(1)
        .saturating_mul(seconds("Interval", 30) + seconds("Timeout", 30));
    let window = seconds("StartPeriod", 0).saturating_add(attempts);
    if window > 480 {
        return Err(LONG);
    }
    Ok(window.max(90))
}
