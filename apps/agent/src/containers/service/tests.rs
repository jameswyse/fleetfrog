use super::*;
use serde_json::json;

fn image(id: char, version: &str) -> Value {
    json!({
        "Id": format!("sha256:{}",id.to_string().repeat(64)),
        "Architecture": "amd64", "Os":"linux",
        "Config": {
            "Env": [format!("VERSION={version}"),"TOKEN=default"],
            "Entrypoint":["/app"], "Cmd":["serve"], "WorkingDir":"/",
            "Labels":{"version":version}
        }
    })
}

fn container(old: &Value) -> Value {
    json!({
        "Id":"1".repeat(64),"Name":"/test-app-1","Image":old["Id"],
        "State":{"Status":"running","Running":true,"StartedAt":"2026-12-29T19:14:16.605077491Z"},
        "Config": {
            "Labels":{ (IMAGE):old["Id"],"com.docker.compose.config-hash":"original",
                "com.docker.compose.project":"test","com.docker.compose.service":"app","version":"1"},
            "Env":["VERSION=1","TOKEN=private"],"Entrypoint":["/app"],"Cmd":["serve"],
            "Image":"app:stable","WorkingDir":"/","Hostname":"1".repeat(12)
        },
        "HostConfig":{
            "NetworkMode":"test_default","AutoRemove":false,"Binds":["test-data:/data:rw"],
            "RestartPolicy":{"Name":"always","MaximumRetryCount":0}
        },
        "NetworkSettings":{"Networks":{"test_default":{
            "NetworkID":"3".repeat(64),"EndpointID":"old","Aliases":["app","test-app-1","1".repeat(12)],"IPAddress":"172.18.0.2"
        }}},
        "Mounts":[{"Type":"volume","Driver":"local","Name":"test-data","Source":"/data-on-host","Destination":"/data","Mode":"rw","RW":true}]
    })
}

#[test]
fn inherits_changed_defaults_without_showing_secrets_or_losing_overrides() {
    let old = image('a', "1");
    let mut new = image('b', "2");
    new["Config"]["Env"] = json!(["VERSION=2", "TOKEN=new-value"]);
    new["Config"]["Cmd"] = json!(["start"]);
    let original = container(&old);
    let plan = definition::plan(&original, &old, &new, "app:stable").unwrap();
    assert_eq!(plan.create["Env"], json!(["TOKEN=private", "VERSION=2"]));
    assert_eq!(plan.create["Cmd"], json!(["start"]));
    assert_eq!(
        plan.create["Labels"]["com.docker.compose.config-hash"],
        "original"
    );
    assert_eq!(plan.create["Labels"][IMAGE], new["Id"]);
    assert_eq!(plan.create["Labels"][SOURCE], "app:stable");
    assert_eq!(plan.create["HostConfig"]["RestartPolicy"]["Name"], "no");
    assert_eq!(plan.restart["Name"], "always");
    assert_eq!(plan.changes, ["Cmd", "Env.VERSION", "Labels.version"]);
    assert_eq!(plan.volumes, ["test-data → /data (rw)"]);
    assert_eq!(
        plan.create["HostConfig"]["Binds"],
        json!(["test-data:/data:rw,nocopy"])
    );
}

#[test]
fn preserves_the_platform_manifest_label_used_by_compose() {
    let mut old = image('a', "1");
    let mut new = image('b', "2");
    let mut original = container(&old);
    original["Config"]["Labels"][IMAGE] = json!("first");
    original["ImageManifestDescriptor"] = json!({"digest":"first"});
    for (image, id) in [(&mut old, "first"), (&mut new, "second")] {
        image["Manifests"] = json!([{"Kind":"image","Available":true,"ID":id,"ImageData":{"Platform":{"os":"linux","architecture":"amd64"}}}]);
    }
    let plan = definition::plan(&original, &old, &new, "app:stable").unwrap();
    assert_eq!(plan.create["Labels"][IMAGE], "second");
    new["Manifests"][0]["ImageData"]["Platform"]["architecture"] = json!("arm64");
    assert!(definition::plan(&original, &old, &new, "app:stable").is_err());
}

#[test]
fn reconnects_anonymous_volumes_and_refuses_changed_storage_before_stopping() {
    let old = image('a', "1");
    let mut new = image('b', "2");
    let mut original = container(&old);
    original["HostConfig"]["Binds"] = Value::Null;
    original["Mounts"][0]["Name"] = json!("e".repeat(64));
    let plan = definition::plan(&original, &old, &new, "app:stable").unwrap();
    assert_eq!(
        plan.create["HostConfig"]["Binds"][0],
        format!("{}:/data:rw,nocopy", "e".repeat(64))
    );
    let mut candidate = original.clone();
    candidate["Image"] = new["Id"].clone();
    candidate["Id"] = json!("2".repeat(64));
    candidate["State"] = json!({"Status":"created","Running":false});
    let mut config = plan.create.clone();
    let fields = config.as_object_mut().unwrap();
    candidate["HostConfig"] = fields.remove("HostConfig").unwrap();
    candidate["NetworkSettings"]["Networks"] =
        fields.remove("NetworkingConfig").unwrap()["EndpointsConfig"].clone();
    config["Hostname"] = json!("2".repeat(12));
    candidate["Config"] = config;
    assert_eq!(plan.verify(&original, &candidate), Ok(()));
    candidate["Mounts"][0]["Name"] = json!("empty");
    assert!(plan.verify(&original, &candidate).is_err());
    new["Config"]["Volumes"] = json!({"/different":{}});
    assert!(definition::plan(&original, &old, &new, "app:stable").is_err());
}

#[test]
fn refuses_unsafe_settings_before_a_pull() {
    let original = container(&image('a', "1"));
    for (field, value) in [
        ("AutoRemove", json!(true)),
        ("VolumesFrom", json!(["other"])),
        ("NetworkMode", json!("container:other")),
        ("IpcMode", json!("container:other")),
        ("Links", json!(["other"])),
        ("PublishAllPorts", json!(true)),
    ] {
        let mut item = original.clone();
        item["HostConfig"][field] = value;
        assert!(definition::validate(&item).is_err(), "{field}");
    }
}

mod recovery;

#[tokio::test]
async fn updates_cannot_overlap_control_or_cleanup() {
    use super::super::control::{BUSY, Operation, run};
    let _held = BUSY.lock().await;
    let result = run(Operation::Cleanup(vec![])).await;
    let value = serde_json::to_value(result).unwrap();
    assert!(
        value["problem"]
            .as_str()
            .unwrap()
            .starts_with("Another container action")
    );
}

#[test]
fn a_late_create_cannot_be_started_after_an_interrupted_request() {
    let row = serde_json::from_value::<super::super::Summary>(json!({
        "Id":"1".repeat(64),"Names":["/site-new-token"],"Image":"app:stable","ImageID":"image",
        "Labels":{(TOKEN):"token"},"State":"created","Status":"Created","Created":1
    }))
    .unwrap();
    assert_eq!(Container::from(row).replacement, Some(State::Blocked));
}

#[test]
fn another_agent_cannot_start_or_clean_up_either_member_after_rename() {
    let make = |id: &str, labels: Value| {
        Container::from(serde_json::from_value::<super::super::Summary>(json!({
        "Id":id.repeat(64),"Names":[format!("/app-{id}")],"Image":"app:stable","ImageID":"image",
        "Labels":labels,"State":"exited","Status":"Exited","Created":1
    })).unwrap())
    };
    let mut pair = [
        make("1", json!({})),
        make("2", json!({(TOKEN):"token",(PREVIOUS):"1".repeat(64)})),
    ];
    mark(&mut pair);
    assert!(pair.iter().all(|c| c.replacement == Some(State::Blocked)));
}

#[test]
fn refuses_unset_defaults_reverse_links_and_long_timeouts_and_preserves_mac() {
    let old = image('a', "1");
    let mut c = container(&old);
    c["NetworkSettings"]["Networks"]["test_default"]["MacAddress"] = json!("02:42:aa:bb:cc:dd");
    let plan = definition::plan(&c, &old, &old, "app:stable").unwrap();
    assert_eq!(
        plan.create["NetworkingConfig"]["EndpointsConfig"]["test_default"]["MacAddress"],
        "02:42:aa:bb:cc:dd"
    );
    c["Config"]["Env"] = json!(["VERSION=1"]);
    assert!(definition::plan(&c, &old, &old, "app:stable").is_err());
    c["NetworkSettings"]["Networks"]["test_default"]["Links"] = json!(["/test-app-1:/other/link"]);
    assert!(review::uses_service(&c, &"1".repeat(64), "test-app-1").unwrap());
    assert!(definition::startup_window(&json!({"StopTimeout":-1})).is_err());
    assert!(
        definition::startup_window(
            &json!({"Healthcheck":{"Test":["CMD","check"],"StartPeriod":120_000_000_000u64}})
        )
        .unwrap()
            > 120
    );
}

#[test]
fn verifies_removed_image_defaults_as_docker_returns_them() {
    for (key, original, inspected) in [
        ("User", json!("1000"), Some(json!(""))),
        ("WorkingDir", json!("/old"), Some(json!(""))),
        ("StopSignal", json!("SIGINT"), None),
        ("Entrypoint", json!(["/app"]), Some(Value::Null)),
        ("Cmd", json!(["serve"]), Some(Value::Null)),
    ] {
        let mut old = image('a', "1");
        old["Config"][key] = original.clone();
        let mut c = container(&old);
        c["Config"][key] = original;
        let mut new = image('b', "2");
        new["Config"].as_object_mut().unwrap().remove(key);
        let plan = definition::plan(&c, &old, &new, "app:stable").unwrap();
        let mut staged = c.clone();
        staged["Id"] = json!("2".repeat(64));
        staged["Image"] = new["Id"].clone();
        staged["State"] = json!({"Status":"created","Running":false});
        let mut cfg = plan.create.clone();
        staged["HostConfig"] = cfg.as_object_mut().unwrap().remove("HostConfig").unwrap();
        staged["NetworkSettings"]["Networks"] = cfg
            .as_object_mut()
            .unwrap()
            .remove("NetworkingConfig")
            .unwrap()["EndpointsConfig"]
            .clone();
        cfg["Hostname"] = json!("2".repeat(12));
        if let Some(value) = inspected {
            cfg[key] = value
        } else {
            cfg.as_object_mut().unwrap().remove(key);
        }
        staged["Config"] = cfg;
        assert_eq!(plan.verify(&c, &staged), Ok(()), "{key}");
    }
}
