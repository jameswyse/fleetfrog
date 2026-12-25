#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use support::World;

#[tokio::test]
async fn the_agent_says_which_tailscale_device_its_machine_is() {
    let mut world = World::new().await;
    world.program(
        "tailscale",
        r#"#!/bin/sh
[ "$TAILSCALE_BE_CLI $*" = "1 status --json --peers=false" ] || exit 1
echo '{"BackendState":"Running","Self":{"ID":"n292kg92CNTRL","HostName":"orchard"}}'
"#,
    );
    world.start();
    world
        .until("the machine's node is reported", |state| {
            state
                .usage_reports
                .iter()
                .any(|report| report["tailscaleNode"] == "n292kg92CNTRL")
        })
        .await;
}
