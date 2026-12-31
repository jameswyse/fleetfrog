#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use serde_json::{Value, json};
use support::World;

const WITHOUT_A_VERSION: [(&str, &str); 7] = [
    ("claude", "claude-code"),
    ("dsh", "deepseek"),
    ("grok", "grok-build"),
    ("pi", "pi"),
    ("kimi", "kimi-code"),
    ("agy", "antigravity"),
    ("zcode", "zcode"),
];

fn program<'a>(report: &'a Value, tool: &str) -> &'a Value {
    report["programs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|program| program["tool"] == tool)
        .unwrap()
}

#[tokio::test]
async fn a_hub_that_records_coding_agents_hears_about_every_one() {
    let mut world = World::new().await;

    world.write(
        "tools/codex/package.json",
        json!({"name": "@openai/codex", "version": "0.180.0"}).to_string(),
        20,
    );
    world.write("tools/codex/bin/codex.js", "", 20);
    for (launcher, _) in WITHOUT_A_VERSION {
        world.write(&format!("bin/{launcher}"), "", 20);
    }
    std::os::unix::fs::symlink(
        world.path("tools/codex/bin/codex.js"),
        world.path("bin/codex"),
    )
    .unwrap();
    let copied = std::process::Command::new("cp")
        .arg(env!("CARGO_BIN_EXE_fleetfrog"))
        .arg(world.path("bin/opencode"))
        .status()
        .unwrap();
    assert!(copied.success());
    world.state().configuration["recordsCodingAgents"] = true.into();
    world.start();
    world
        .until("the coding agents are reported", |state| {
            !state.coding_agents.is_empty()
        })
        .await;

    let state = world.state();
    let [report] = state.coding_agents.as_slice() else {
        panic!("one report: {:?}", state.coding_agents)
    };

    assert_eq!(report["programs"].as_array().unwrap().len(), 9);
    for (_, tool) in WITHOUT_A_VERSION {
        assert_eq!(
            *program(report, tool),
            json!({"_tag": "Installed", "tool": tool, "version": null})
        );
    }
    assert_eq!(
        *program(report, "codex"),
        json!({"_tag": "Installed", "tool": "codex", "version": "0.180.0"})
    );
    assert!(program(report, "opencode")["version"].is_string());
}

#[tokio::test]
async fn grok_npm_reports_the_version_from_the_configured_home() {
    let mut world = World::new().await;
    let launcher = "node_modules/@xai-official/grok/bin/grok";
    world.write(launcher, "#!/usr/bin/env node\n", 20);
    world.write(".grok/bin/grok", "", 20);
    world.write("custom/bin/grok", "", 20);
    std::fs::copy(
        env!("CARGO_BIN_EXE_fleetfrog"),
        world.path("custom/bin/grok"),
    )
    .unwrap();
    std::fs::create_dir_all(world.path("bin")).unwrap();
    std::os::unix::fs::symlink(world.path(launcher), world.path("bin/grok")).unwrap();
    world.state().configuration["recordsCodingAgents"] = true.into();
    world.start_with("GROK_HOME", &world.text_path("custom"));
    world
        .until("the coding agents are reported", |state| {
            !state.coding_agents.is_empty()
        })
        .await;

    let state = world.state();
    assert!(program(&state.coding_agents[0], "grok-build")["version"].is_string());
}

#[tokio::test]
async fn coding_agents_are_reported_only_while_the_machine_shares_sessions() {
    let mut world = World::new().await;
    world.write("bin/claude", "", 20);
    world.state().configuration["recordsCodingAgents"] = true.into();
    world
        .command(&["agent", "deny", "sessions"])
        .status()
        .await
        .unwrap();
    world.start();
    world
        .until("the machine's usage is reported", |state| {
            state
                .requests
                .iter()
                .any(|request| request == "ReportUsage")
        })
        .await;
    assert!(world.state().coding_agents.is_empty());

    world
        .command(&["agent", "allow", "sessions"])
        .status()
        .await
        .unwrap();
    world
        .until("the coding agents are reported", |state| {
            !state.coding_agents.is_empty()
        })
        .await;
    world.stop().await;
}
