#![cfg(target_os = "macos")]

#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde_json::{Value, json};
use support::World;

fn saved(world: &World) -> Value {
    serde_json::from_slice(&std::fs::read(world.path("config/menu-bar.json")).unwrap()).unwrap()
}

#[tokio::test]
async fn the_hub_shows_the_menu_bar_and_gives_it_the_dashboards_address() {
    let mut world = World::new().await;

    world.start();
    world.send(json!({"_tag": "SetMenuBar", "visible": true}));
    world
        .until("the agent says its menu bar shows", |state| {
            state
                .advertised
                .iter()
                .any(|capabilities| capabilities["menuBarVisible"] == true)
        })
        .await;

    while saved(&world)["dashboard"].is_null() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let saved = saved(&world);

    assert_eq!(saved["visible"], true);
    assert_eq!(saved["icon"], "colour");
    assert_eq!(saved["dashboard"]["address"], "http://127.0.0.1:7420");
}

#[tokio::test]
async fn the_menu_reads_its_limits_again_once_the_hub_stops_collecting_sessions() {
    let mut world = World::new().await;
    let reads = |state: &support::State| {
        state
            .requests
            .iter()
            .filter(|request| *request == "ReadMenuBar")
            .count()
    };

    world.write("config/menu-bar.json", r#"{"visible":true}"#, 0);
    world.collect(&["codex"]);
    world.start();
    world
        .until("the menu bar has read from the hub twice", |state| {
            reads(state) == 2
        })
        .await;
    world.collect(&[]);
    world
        .until("the menu bar has read again", |state| reads(state) == 3)
        .await;
}

#[tokio::test]
async fn hiding_the_menu_bar_from_a_terminal_reaches_the_hub() {
    let mut world = World::new().await;

    assert!(
        world
            .command(&["agent", "menu-bar", "show"])
            .status()
            .await
            .unwrap()
            .success()
    );
    world.start();
    until_the_hub_is_read(&world).await;
    assert!(
        world
            .command(&["agent", "menu-bar", "hide"])
            .status()
            .await
            .unwrap()
            .success()
    );
    world
        .until("the agent says its menu bar is hidden", |state| {
            state
                .advertised
                .iter()
                .any(|capabilities| capabilities["menuBarVisible"] == false)
        })
        .await;
}

const LAUNCH_SERVICES: &str = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const SHOWS_THE_MENU: &str = r#"{"visible":true}"#;

#[derive(Debug, PartialEq)]
struct Menu {
    pid: String,
    priority: i32,
    has_an_agent: bool,
}

fn output(program: &str, arguments: &[&str]) -> String {
    let output = Command::new(program).args(arguments).output().unwrap();

    String::from_utf8(output.stdout).unwrap()
}

fn menus(world: &World) -> Vec<Menu> {
    let program = world.text_path("config/FleetFrog.app/Contents/MacOS/FleetFrog");

    output("ps", &["-axwwo", "pid=,pri=,command="])
        .lines()
        .filter(|process| process.contains(&program))
        .map(|process| {
            let mut columns = process.split_whitespace();

            Menu {
                pid: columns.next().unwrap().into(),
                priority: columns.next().unwrap().parse().unwrap(),
                has_an_agent: process.contains(" menu-bar "),
            }
        })
        .collect()
}

async fn until_menus(world: &World, what: &str, reached: impl Fn(&[Menu]) -> bool) -> Vec<Menu> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(40);

    loop {
        let menus = menus(world);

        if reached(&menus) {
            return menus;
        }

        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting until {what}: {menus:?}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn until_the_menu_runs(world: &World) -> Menu {
    until_menus(world, "one menu runs", |menus| {
        matches!(
            menus,
            [Menu {
                has_an_agent: true,
                ..
            }]
        )
    })
    .await
    .remove(0)
}

async fn until_no_menu_runs(world: &World) {
    until_menus(world, "the menu has left", <[_]>::is_empty).await;
}

async fn until_macos_opens(application: &str) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);

    while !Command::new("open")
        .args(["-g", application])
        .status()
        .unwrap()
        .success()
    {
        assert!(
            tokio::time::Instant::now() < deadline,
            "macOS never opened the app"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn until_the_hub_is_read(world: &World) {
    world
        .until("the menu bar has read from the hub", |state| {
            state
                .requests
                .iter()
                .any(|request| request == "ReadMenuBar")
        })
        .await;
}

#[tokio::test]
async fn the_menu_runs_as_an_app_while_its_agent_runs_as_background_work() {
    const BACKGROUND_WORK: i32 = 20;

    let mut world = World::new().await;
    let in_front = output("lsappinfo", &["front"]);

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    world.start_command(world.command_at(
        Path::new("/usr/sbin/taskpolicy"),
        &[
            "-c",
            "utility",
            env!("CARGO_BIN_EXE_fleetfrog"),
            "agent",
            "run",
        ],
    ));

    let menu = until_the_menu_runs(&world).await;

    until_the_hub_is_read(&world).await;
    assert!(menu.priority > BACKGROUND_WORK, "{menu:?}");
    assert_eq!(output("lsappinfo", &["front"]), in_front);
    assert!(
        output(
            "lsappinfo",
            &["info", "-only", "ApplicationType", &menu.pid]
        )
        .contains("UIElement"),
        "it has a Dock icon"
    );
}

#[tokio::test]
async fn the_menu_leaves_with_its_agent_and_comes_back_after_a_crash() {
    let mut world = World::new().await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    world.start();

    let first = until_the_menu_runs(&world).await;

    until_the_hub_is_read(&world).await;
    output("kill", &["-KILL", &first.pid]);
    until_menus(
        &world,
        "another menu runs",
        |menus| matches!(menus, [menu] if menu.pid != first.pid),
    )
    .await;
    world.stop_as_a_service_does().await;
    until_no_menu_runs(&world).await;

    world.start();
    until_the_menu_runs(&world).await;
    world.stop().await;
    until_no_menu_runs(&world).await;
}

#[tokio::test]
async fn an_updated_agent_replaces_the_app_and_shows_one_menu() {
    let mut world = World::new().await;
    let properties = "config/FleetFrog.app/Contents/Info.plist";

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    world.write(properties, "an earlier version", 0);
    world.write("config/FleetFrog.app/earlier", "", 0);
    world.start();
    until_the_menu_runs(&world).await;

    assert!(!world.path("config/FleetFrog.app/earlier").exists());
    assert_ne!(
        std::fs::read(world.path(properties)).unwrap(),
        b"an earlier version"
    );
    assert_eq!(
        world
            .path("config/FleetFrog.app")
            .metadata()
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
}

#[tokio::test]
async fn choosing_a_notification_never_leaves_a_second_menu() {
    let mut world = World::new().await;
    let application = world.text_path("config/FleetFrog.app");

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    world.start();

    let running = until_the_menu_runs(&world).await;

    until_the_hub_is_read(&world).await;
    output("open", &["-g", &application]);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(
        menus(&world)
            .into_iter()
            .map(|menu| menu.pid)
            .collect::<Vec<_>>(),
        [running.pid]
    );

    world.stop_as_a_service_does().await;
    until_no_menu_runs(&world).await;
    until_macos_opens(&application).await;
    until_menus(&world, "macOS starts the app by itself", |menus| {
        matches!(
            menus,
            [Menu {
                has_an_agent: false,
                ..
            }]
        )
    })
    .await;
    world.start();
    until_the_menu_runs(&world).await;
}

#[tokio::test]
async fn uninstalling_the_agent_removes_the_app() {
    let mut world = World::new().await;
    let application = world.text_path("config/FleetFrog.app");
    let registered = || output(LAUNCH_SERVICES, &["-dump"]).contains(&application);

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    world.start();
    until_the_menu_runs(&world).await;
    assert!(registered());
    world.stop_as_a_service_does().await;
    assert!(
        world
            .command(&["agent", "uninstall"])
            .status()
            .await
            .unwrap()
            .success()
    );

    assert!(!world.path("config/FleetFrog.app").exists());
    assert!(!registered());
}

struct App {
    path: String,
    settings: String,
}

impl App {
    async fn packaged(world: &World, folder: &str) -> App {
        let path = world.text_path(&format!("{folder}/FleetFrog.app"));

        assert!(
            world
                .command(&["write-unsigned-app", &path])
                .status()
                .await
                .unwrap()
                .success()
        );
        output("codesign", &["--force", "--sign", "-", &path]);
        App {
            path,
            settings: format!("FLEETFROG_CONFIG_DIR={}", world.text_path("config")),
        }
    }

    fn program(&self) -> String {
        format!("{}/Contents/MacOS/FleetFrog", self.path)
    }

    fn agent(&self, world: &World) -> tokio::process::Command {
        world.command_at(Path::new(&self.program()), &["agent", "run"])
    }

    fn open_another(&self) {
        let opened = Command::new("open")
            .args(["-g", "-n", "--env", "FLEETFROG_INSTANCE=dev", "--env"])
            .args([&self.settings, &self.path])
            .status()
            .unwrap();

        assert!(opened.success());
    }

    fn running(&self) -> Vec<String> {
        let program = self.program();

        output("ps", &["-axwwo", "pid=,command="])
            .lines()
            .filter(|process| process.contains(&program) && !process.contains(" agent run"))
            .map(|process| process.split_whitespace().next().unwrap().into())
            .collect()
    }

    async fn until_one_runs(&self) -> String {
        self.until("one menu runs", |running| running.len() == 1)
            .await
            .remove(0)
    }

    async fn until(&self, what: &str, reached: impl Fn(&[String]) -> bool) -> Vec<String> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(40);

        loop {
            let running = self.running();

            if reached(&running) {
                return running;
            }

            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting until {what}: {running:?}"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

const LONGER_THAN_AN_APP_WAITS_FOR_ITS_AGENT: Duration = Duration::from_secs(12);
const LONGER_THAN_A_SECOND_MENU_STAYS: Duration = Duration::from_secs(4);

#[tokio::test]
async fn the_app_stays_open_while_its_agent_restarts() {
    let mut world = World::new().await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);

    let app = App::packaged(&world, "Applications").await;

    world.start_command(app.agent(&world));

    let menu = app.until_one_runs().await;

    until_the_hub_is_read(&world).await;
    world.stop_as_a_service_does().await;
    world.start_command(app.agent(&world));
    tokio::time::sleep(LONGER_THAN_AN_APP_WAITS_FOR_ITS_AGENT).await;
    assert_eq!(app.running(), std::slice::from_ref(&menu));
    app.open_another();
    tokio::time::sleep(LONGER_THAN_A_SECOND_MENU_STAYS).await;
    assert_eq!(app.running(), [menu]);

    world.stop_as_a_service_does().await;
    app.until("the app has left without its agent", <[_]>::is_empty)
        .await;
}

#[tokio::test]
async fn an_agent_replaces_an_app_from_another_place_with_its_own() {
    let mut world = World::new().await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);

    let first = App::packaged(&world, "Downloads").await;
    let second = App::packaged(&world, "Applications").await;

    world.start_command(first.agent(&world));
    first.until_one_runs().await;
    until_the_hub_is_read(&world).await;
    world.stop_as_a_service_does().await;
    world.start_command(second.agent(&world));
    second.until_one_runs().await;
    first.until("the other app has left", <[_]>::is_empty).await;
}

#[tokio::test]
async fn a_hidden_menu_leaves_after_its_app_is_opened() {
    let mut world = World::new().await;
    let app = App::packaged(&world, "Applications").await;

    world.start_command(app.agent(&world));
    until_the_agent_listens(&world).await;
    app.open_another();
    app.until_one_runs().await;
    app.until("the hidden menu has left", <[_]>::is_empty).await;
    tokio::time::sleep(LONGER_THAN_A_SECOND_MENU_STAYS).await;
    assert!(app.running().is_empty());
}

#[tokio::test]
async fn an_app_that_reaches_its_agent_cannot_change_what_the_agent_allows() {
    let mut world = World::new().await;
    let app = App::packaged(&world, "Applications").await;

    world.start_command(app.agent(&world));
    until_the_agent_listens(&world).await;

    let policy = || std::fs::read(world.path("config/policy.json")).ok();
    let before = policy();
    let version = output(&app.program(), &["--version"]);
    let version = version.split_whitespace().last().unwrap();
    let mut menu = UnixStream::connect(world.path("config/app.sock")).unwrap();

    for event in [
        json!({"Started": {"version": version, "application": app.path}}),
        json!({"ChoseManagement": false}),
        json!({"ChoseManagement": true}),
        json!({"ChoseManagement": false}),
        json!({"ChoseIcon": "mono"}),
    ] {
        writeln!(menu, "{event}").unwrap();
    }

    while saved(&world)["icon"] != "mono" {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    assert_eq!(policy(), before);
}

async fn until_the_agent_listens(world: &World) {
    while UnixStream::connect(world.path("config/app.sock")).is_err() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}
