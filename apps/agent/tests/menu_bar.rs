#![cfg(target_os = "macos")]

#[expect(dead_code, reason = "history tests use the rest")]
mod support;

use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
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
    let app = App::packaged(&world, "Applications").await;

    world.start_command(app.agent(&world));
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
    let app = App::packaged(&world, "Applications").await;
    world.start_command(app.agent(&world));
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
    let app = App::packaged(&world, "Applications").await;
    world.start_command(app.agent(&world));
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

const SHOWS_THE_MENU: &str = r#"{"visible":true}"#;

fn output(program: &str, arguments: &[&str]) -> String {
    let output = Command::new(program).args(arguments).output().unwrap();

    String::from_utf8(output.stdout).unwrap()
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

fn windows(process: &str) -> String {
    let script = format!(
        "ObjC.import('CoreGraphics');
        ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0)))
            .filter(window => window.kCGWindowOwnerPID === {process})
            .filter(window => window.kCGWindowLayer === 0 && window.kCGWindowIsOnscreen)
            .map(window => window.kCGWindowBounds.Height < 440 ? 'Move' : window.kCGWindowBounds.Width < 660 ? 'Setup' : 'Settings')
            .join(',')"
    );

    output("osascript", &["-l", "JavaScript", "-e", &script])
        .trim()
        .to_owned()
}

struct App {
    path: String,
    settings: String,
    home: String,
}

impl App {
    async fn packaged(world: &World, folder: &str) -> App {
        Self::packaged_for(world, folder, "dev").await
    }

    async fn packaged_for(world: &World, folder: &str, instance: &str) -> App {
        let path = world.text_path(&format!("{folder}/FleetFrog.app"));

        assert!(
            world
                .command(&["write-unsigned-app", &path])
                .env("FLEETFROG_INSTANCE", instance)
                .status()
                .await
                .unwrap()
                .success()
        );
        output("codesign", &["--force", "--sign", "-", &path]);
        App {
            path,
            settings: format!("FLEETFROG_CONFIG_DIR={}", world.text_path("config")),
            home: format!("HOME={}", world.text_path("")),
        }
    }

    fn program(&self) -> String {
        format!("{}/Contents/MacOS/FleetFrog", self.path)
    }

    fn register_in(&self, world: &World) {
        world.write(
            "Library/LaunchAgents/net.fleetfrog.agent-dev.plist",
            format!(
                r#"<plist version="1.0"><dict><key>ProgramArguments</key><array><string>{}</string><string>agent</string><string>run</string></array></dict></plist>"#,
                self.program()
            ),
            0,
        );
    }

    fn agent(&self, world: &World) -> tokio::process::Command {
        world.command_at(Path::new(&self.program()), &["agent", "run"])
    }

    fn open_as_the_agent_does(&self) {
        self.open(&[
            "--env",
            "FLEETFROG_INSTANCE=dev",
            "--env",
            "FLEETFROG_OPENED_BY_AGENT=1",
        ]);
    }

    fn open_as_a_person_does(&self) {
        self.open(&[]);
    }

    fn open(&self, arguments: &[&str]) {
        let opened = Command::new("open")
            .args(["-g", "-n", "--env"])
            .arg(&self.settings)
            .arg("--env")
            .arg(&self.home)
            .args(arguments)
            .arg(&self.path)
            .status()
            .unwrap();

        assert!(opened.success());
    }

    async fn until_its_windows_are(&self, process: &str, expected: &str) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);

        while windows(process) != expected {
            assert!(
                tokio::time::Instant::now() < deadline,
                "timed out waiting for {expected}, found {}",
                windows(process)
            );
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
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

impl Drop for App {
    fn drop(&mut self) {
        for process in self.running() {
            let _ = Command::new("kill").arg(process).status();
        }
    }
}

const LONGER_THAN_AN_APP_STAYS_WITHOUT_ITS_AGENT: Duration = Duration::from_secs(12);

#[tokio::test]
async fn an_apps_commands_change_its_own_instance() {
    let world = World::new().await;
    let app = App::packaged(&world, "Applications").await;

    assert!(
        world
            .command_at(Path::new(&app.program()), &["agent", "deny", "git"])
            .env_remove("FLEETFROG_INSTANCE")
            .env_remove("FLEETFROG_CONFIG_DIR")
            .env("HOME", world.path("person"))
            .status()
            .await
            .unwrap()
            .success()
    );
    assert!(
        world
            .path("person/.config/fleetfrog-dev/policy.json")
            .exists()
    );
    assert!(!world.path("person/.config/fleetfrog").exists());
}

#[tokio::test]
async fn an_agent_outside_an_app_has_no_menu_bar() {
    let mut world = World::new().await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    world.start();
    world
        .until("the agent connects", |state| {
            state.requests.iter().any(|request| request == "Connect")
        })
        .await;
    assert!(
        world
            .command(&["agent", "deny", "git"])
            .status()
            .await
            .unwrap()
            .success()
    );
    world
        .until("the agent has reported its capabilities", |state| {
            !state.advertised.is_empty()
        })
        .await;
    assert!(world.state().advertised.iter().all(|capabilities| {
        capabilities
            .get("menuBarVisible")
            .is_none_or(Value::is_null)
    }));
    assert!(!world.path("config/FleetFrog.app").exists());
}

#[tokio::test]
async fn the_app_runs_above_its_agents_background_priority_without_a_dock_icon() {
    const BACKGROUND_WORK: i32 = 20;

    let mut world = World::new().await;
    let app = App::packaged(&world, "Applications").await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    world.start_command(world.command_at(
        Path::new("/usr/sbin/taskpolicy"),
        &["-c", "utility", &app.program(), "agent", "run"],
    ));
    until_the_hub_is_read(&world).await;

    let menu = app.until_one_runs().await;
    let priority = output("ps", &["-o", "pri=", "-p", &menu]);

    assert!(priority.trim().parse::<i32>().unwrap() > BACKGROUND_WORK);
    assert!(
        !output("lsappinfo", &["info", &output("lsappinfo", &["front"])]).contains(&menu),
        "it came to the front"
    );
    assert!(
        output("lsappinfo", &["info", "-only", "ApplicationType", &menu]).contains("UIElement"),
        "it has a Dock icon"
    );
}

#[tokio::test]
async fn the_app_comes_back_after_a_crash() {
    let mut world = World::new().await;
    let app = App::packaged(&world, "Applications").await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    world.start_command(app.agent(&world));

    let first = app.until_one_runs().await;

    until_the_hub_is_read(&world).await;
    output("kill", &["-KILL", &first]);
    app.until(
        "another menu runs",
        |running| matches!(running, [pid] if *pid != first),
    )
    .await;
}

#[tokio::test]
async fn the_app_stays_open_while_its_agent_restarts() {
    let mut world = World::new().await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);

    let app = App::packaged(&world, "Applications").await;

    world.start_command(app.agent(&world));
    app.until_one_runs().await;
    app.open_as_the_agent_does();
    tokio::time::sleep(LONGER_THAN_AN_APP_STAYS_WITHOUT_ITS_AGENT).await;

    let connected = app.running();

    assert_eq!(connected.len(), 1);
    world.stop_as_a_service_does().await;
    world.start_command(app.agent(&world));
    tokio::time::sleep(LONGER_THAN_AN_APP_STAYS_WITHOUT_ITS_AGENT).await;
    assert_eq!(app.running(), connected);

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
    app.open_as_the_agent_does();
    app.until_one_runs().await;
    app.until("the hidden menu has left", <[_]>::is_empty).await;
    tokio::time::sleep(LONGER_THAN_AN_APP_STAYS_WITHOUT_ITS_AGENT).await;
    assert!(app.running().is_empty());
}

#[tokio::test]
async fn a_new_installation_shows_setup_without_pairing_or_registering_a_service() {
    let world = World::new().await;
    std::fs::rename(world.path("config/agent.json"), world.path("unused")).unwrap();
    let app = App::packaged(&world, "Applications").await;
    app.open_as_a_person_does();
    let opened = app.until_one_runs().await;
    app.until_its_windows_are(&opened, "Setup").await;
    assert!(!world.path("config/agent.json").exists());
    assert!(!world.path("Library/LaunchAgents").exists());
}

#[tokio::test]
async fn an_app_a_person_opens_shows_its_settings_and_stays_without_its_agent() {
    let mut world = World::new().await;
    let app = App::packaged(&world, "Applications").await;

    world.write("config/menu-bar.json", r#"{"visible":false}"#, 0);
    app.open_as_a_person_does();

    let opened = app.until_one_runs().await;

    app.until_its_windows_are(&opened, "Settings").await;
    tokio::time::sleep(LONGER_THAN_AN_APP_STAYS_WITHOUT_ITS_AGENT).await;
    assert_eq!(app.running(), [opened.as_str()]);

    world.start_command(app.agent(&world));
    until_the_agent_listens(&world).await;
    tokio::time::sleep(LONGER_THAN_AN_APP_STAYS_WITHOUT_ITS_AGENT).await;
    assert_eq!(app.running(), [opened.as_str()]);
}

#[tokio::test]
async fn a_download_without_an_installation_never_contacts_the_agent() {
    let world = World::new().await;
    let app = App::packaged(&world, "Downloads").await;
    only_shows_move(&world, &app, &[]).await;
}

#[tokio::test]
async fn an_app_in_a_read_only_folder_never_contacts_the_agent() {
    let world = World::new().await;
    let app = App::packaged(&world, "Applications").await;
    let folder = world.path("Applications");
    let original = folder.metadata().unwrap().permissions();
    std::fs::set_permissions(&folder, PermissionsExt::from_mode(0o555)).unwrap();
    only_shows_move(&world, &app, &[]).await;
    std::fs::set_permissions(&folder, original).unwrap();
}

#[tokio::test]
async fn a_download_wont_open_the_installation_for_another_instance() {
    let world = World::new().await;
    let installed = App::packaged(&world, "Applications").await;
    let download = App::packaged(&world, "Downloads").await;
    only_shows_move(
        &world,
        &download,
        &["--env", "FLEETFROG_INSTANCE=first-launch-fixture"],
    )
    .await;
    assert!(installed.running().is_empty());
}

async fn only_shows_move(world: &World, app: &App, arguments: &[&str]) {
    let socket = UnixListener::bind(world.path("config/app.sock")).unwrap();
    socket.set_nonblocking(true).unwrap();
    app.open(arguments);
    let running = app.until_one_runs().await;
    app.until_its_windows_are(&running, "Move").await;
    assert_eq!(
        socket.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[tokio::test]
async fn opening_a_download_starts_the_installed_app_in_a_linked_applications_folder() {
    let world = World::new().await;
    let installed = App::packaged(&world, "Apps").await;
    std::os::unix::fs::symlink(world.path("Apps"), world.path("Applications")).unwrap();
    let download = App::packaged(&world, "Downloads").await;
    download.register_in(&world);
    download.open_as_a_person_does();
    let running = installed.until_one_runs().await;
    installed.until_its_windows_are(&running, "Settings").await;
    download
        .until("the download has quit", <[_]>::is_empty)
        .await;
}

#[tokio::test]
async fn opening_either_copy_shows_settings_in_the_app_the_service_uses() {
    for from in ["Downloads", "Applications"] {
        let world = World::new().await;
        let mut registered = App::packaged(&world, "Applications").await;
        let renamed = world.text_path("Applications/FleetFrog Local.app");
        std::fs::rename(&registered.path, &renamed).unwrap();
        registered.path = renamed;
        let other = App::packaged(&world, "Applications").await;
        let download = App::packaged(&world, "Downloads").await;
        registered.register_in(&world);

        let opened = if from == "Downloads" {
            &download
        } else {
            &other
        };
        opened.open_as_a_person_does();
        let running = registered.until_one_runs().await;
        registered.until_its_windows_are(&running, "Settings").await;
        opened.until("the other copy quits", <[_]>::is_empty).await;
        assert!(other.running().is_empty());
    }
}

#[tokio::test]
async fn opening_a_working_installation_when_the_registered_copy_is_broken() {
    let world = World::new().await;
    let mut registered = App::packaged(&world, "Applications").await;
    let renamed = world.text_path("Applications/FleetFrog Local.app");
    std::fs::rename(&registered.path, &renamed).unwrap();
    registered.path = renamed;
    registered.register_in(&world);
    std::fs::rename(registered.program(), world.path("missing")).unwrap();
    let other = App::packaged(&world, "Applications").await;
    other.open_as_a_person_does();
    let running = other.until_one_runs().await;
    other.until_its_windows_are(&running, "Settings").await;
}

#[tokio::test]
async fn opening_a_download_reopens_the_installed_app_without_a_second_window() {
    let mut world = World::new().await;
    let installed = App::packaged(&world, "Applications").await;
    let download = App::packaged(&world, "Downloads").await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);
    installed.open_as_the_agent_does();
    let running = installed.until_one_runs().await;
    world.start_command(installed.agent(&world));
    until_the_hub_is_read(&world).await;
    assert_eq!(windows(&running), "");
    download.open_as_a_person_does();
    installed.until_its_windows_are(&running, "Settings").await;
    download
        .until("the download has quit", <[_]>::is_empty)
        .await;
    assert_eq!(installed.running(), [running]);
}

#[tokio::test]
async fn opening_an_app_its_agent_opened_shows_its_settings() {
    let mut world = World::new().await;

    world.write("config/menu-bar.json", SHOWS_THE_MENU, 0);

    let app = App::packaged_for(&world, "Applications", "reopen").await;
    let mut agent = app.agent(&world);
    agent.env_remove("FLEETFROG_INSTANCE");
    world.start_command(agent);

    let running = app.until_one_runs().await;

    until_the_hub_is_read(&world).await;
    assert_eq!(windows(&running), "");
    output("open", &[&app.path]);
    app.until_its_windows_are(&running, "Settings").await;
    assert_eq!(app.running(), [running.as_str()]);
}

async fn until_the_agent_listens(world: &World) {
    while UnixStream::connect(world.path("config/app.sock")).is_err() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}
