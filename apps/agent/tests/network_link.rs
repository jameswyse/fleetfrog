#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use support::World;

const KNOWN_TYPES: [&str; 5] = ["ethernet", "wifi", "cellular", "virtual", "vpn"];

#[tokio::test]
async fn the_agent_reports_only_the_type_and_speed_of_its_network_link() {
    let mut world = World::new().await;
    world.start();
    world
        .until("the machine's usage is reported", |state| {
            !state.usage_reports.is_empty()
        })
        .await;

    let usage = world.state().usage_reports[0]["usage"].clone();
    println!("network link on this machine: {}", usage["networkLink"]);

    let Some(link) = usage.get("networkLink") else {
        return;
    };
    let link = link.as_object().unwrap();

    assert!(KNOWN_TYPES.contains(&link["type"].as_str().unwrap()));
    assert!(
        link.keys()
            .all(|key| key == "type" || key == "bitsPerSecond")
    );

    if let Some(speed) = link.get("bitsPerSecond") {
        assert_eq!(link["type"], "ethernet");
        assert!(speed.as_u64().is_some_and(|speed| speed > 0));
    }
}
