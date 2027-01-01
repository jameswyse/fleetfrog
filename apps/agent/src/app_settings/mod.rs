mod installation;
mod setup;
pub(crate) use installation::{guard_uninstall, remove_link, switch_agent};
mod window;

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

pub use window::{check_location, close_for_good, is_open, open};

use crate::client::views::agent_name;
use crate::local_settings::Change;
use crate::menu_bar::settings::{self, IconStyle, Topic};
use crate::menu_bar::{HubState, LIMIT_TOOLS, Snapshot, status};
use crate::protocol::Tier;
use crate::time::Utc;
use crate::transfer::access::{self, Group};
use crate::version::agent_build;
use crate::{log, policy, private_folders, service};

static LATEST: Mutex<Latest> = Mutex::new(Latest {
    snapshot: None,
    switching: false,
    link_when_connected: false,
    offered_limits: BTreeSet::new(),
    notifications_blocked: false,
});

struct Latest {
    switching: bool,
    link_when_connected: bool,
    snapshot: Option<Snapshot>,
    offered_limits: BTreeSet<&'static str>,
    notifications_blocked: bool,
}

impl Latest {
    fn follow(&mut self, snapshot: &Snapshot) {
        self.offered_limits.extend(snapshot.choices_of_limits());
        self.snapshot = Some(snapshot.clone());
    }
}

pub fn follow(snapshot: &Snapshot) -> bool {
    let mut latest = LATEST.lock().unwrap();
    latest.follow(snapshot);
    if latest.switching {
        return false;
    }
    if latest.link_when_connected && matches!(snapshot.hub, HubState::Connected) {
        latest.link_when_connected = false;
        drop(latest);
        std::thread::spawn(installation::link_after_connection);
    }
    true
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Connection {
    Connecting,
    Connected,
    Unreachable,
    NotRunning,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Live {
    connection: Connection,
    status: String,
    hub: String,
    dashboard: Option<String>,
    linked_machines: Option<Vec<String>>,
    notifications_blocked: bool,
}

impl Live {
    fn of(latest: &Latest) -> Self {
        let snapshot = latest.snapshot.as_ref();

        Self {
            connection: match snapshot.map(|snapshot| &snapshot.hub) {
                Some(HubState::NotRunning) => Connection::NotRunning,
                Some(HubState::Connected) => Connection::Connected,
                Some(HubState::Unreachable { .. }) => Connection::Unreachable,
                Some(HubState::Connecting) | None => Connection::Connecting,
            },
            status: snapshot
                .map(|snapshot| status(snapshot, Utc::now()))
                .unwrap_or_default(),
            hub: snapshot
                .map(|snapshot| snapshot.hub_name.clone())
                .unwrap_or_default(),
            dashboard: snapshot.and_then(|snapshot| snapshot.dashboard.clone()),
            linked_machines: snapshot.and_then(|snapshot| snapshot.linked_machines.clone()),
            notifications_blocked: latest.notifications_blocked,
        }
    }
}

#[derive(Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Choice {
    Permission { tier: Tier, allow: bool },
    LeaveOut { folder: String },
    ShareAgain { folder: String },
    StartAtLogin(bool),
    Visible(bool),
    Icon(IconStyle),
    Notifications { topic: Topic, on: bool },
    Limit { tool: String, shown: bool },
    ShowLinks(bool),
    ShowCode,
    CreateCode,
    Link { code: String },
    LinkAgain,
    Unlink,
    AddFolder { tier: Tier, folder: String },
    AddInbox,
    RemoveFolder { tier: Tier, folder: String },
    Start,
    RegisterAndStart,
    Quit(bool),
}

#[derive(Serialize)]
struct Answer {
    #[serde(flatten)]
    shown: Shown,
    #[serde(flatten)]
    result: Changes,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changes {
    code: Option<String>,
    confirm_quit: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    problem: Option<String>,
    version: String,
    launch_agent: Option<service::LaunchAgent>,
    needs_registration: bool,
    updating: bool,
    live: Live,
    permissions: BTreeMap<&'static str, Permission>,
    unreadable_permissions: Option<String>,
    left_out: Vec<String>,
    unreadable_left_out: Option<String>,
    files: Files,
    menu_bar: MenuBar,
    log: String,
}

#[derive(Serialize)]
struct Permission {
    name: &'static str,
    explanation: &'static str,
    on: bool,
}

#[derive(Serialize)]
struct MenuBar {
    visible: bool,
    icon: IconStyle,
    alerts: bool,
    resets: bool,
    limits: Vec<Limit>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Files {
    linked: bool,
    has_code: bool,
    send: Vec<String>,
    receive: Vec<String>,
    unreadable: Option<String>,
}

impl Files {
    fn now() -> Self {
        let paths = |settings: &access::Settings, tier| {
            let roots = settings.roots(tier).iter();

            roots.map(|root| root.path.clone()).collect()
        };

        match access::configured() {
            Ok(Some(settings)) => Self {
                linked: settings.is_for_this_pairing(),
                has_code: settings.code().is_ok(),
                send: paths(&settings, Tier::Send),
                receive: paths(&settings, Tier::Receive),
                unreadable: None,
            },
            Ok(None) => Self::default(),
            Err(_) => Self {
                unreadable: Some(access::file()),
                ..Self::default()
            },
        }
    }
}

#[derive(Serialize)]
struct Limit {
    tool: &'static str,
    name: &'static str,
    shown: bool,
}

impl Shown {
    fn now(problem: Option<String>) -> Self {
        let policy = policy::load_policy();
        let left_out = private_folders::load();
        let menu_bar = settings::load();
        let files = Files::now();
        let is_on = |tier| {
            let lacks_folders = match tier {
                Tier::Send => files.send.is_empty(),
                Tier::Receive => files.receive.is_empty(),
                _ => false,
            };

            !lacks_folders && policy.as_ref().is_ok_and(|policy| policy.allows(tier))
        };
        let permissions = Tier::ALL.map(|tier| {
            let permission = Permission {
                name: tier.name(),
                explanation: tier.explanation(),
                on: is_on(tier),
            };

            (tier.as_str(), permission)
        });

        let mut latest = LATEST.lock().unwrap();

        latest.offered_limits.extend(
            LIMIT_TOOLS
                .into_iter()
                .filter(|tool| menu_bar.shown_limits.contains(*tool)),
        );

        Self {
            problem,
            version: agent_build(),
            launch_agent: service::launch_agent(),
            needs_registration: needs_registration(),
            updating: installation::updating(),
            permissions: permissions.into(),
            unreadable_permissions: policy.as_ref().err().map(|error| error.path.clone()),
            unreadable_left_out: left_out.as_ref().err().map(|error| error.path.clone()),
            left_out: left_out.map(|folders| folders.paths()).unwrap_or_default(),
            menu_bar: MenuBar {
                visible: menu_bar.visible,
                icon: menu_bar.icon,
                alerts: menu_bar.notifies_about(Topic::Alerts),
                resets: menu_bar.notifies_about(Topic::Resets),
                limits: LIMIT_TOOLS
                    .into_iter()
                    .map(|tool| Limit {
                        tool,
                        name: agent_name(tool),
                        shown: menu_bar.shown_limits.contains(tool),
                    })
                    .filter(|limit| latest.offered_limits.contains(limit.tool))
                    .collect(),
            },
            files,
            log: service::log_location(),
            live: Live::of(&latest),
        }
    }
}

fn apply(choice: Choice) -> Result<Changes, String> {
    let _update = installation::editable()?;
    let mut changes = Changes::default();
    match choice {
        Choice::Permission { tier, allow } => save(Change::permission(tier, allow)?),
        Choice::LeaveOut { folder } => save(Change::exclude(&folder)?),
        Choice::ShareAgain { folder } => save(Change::Include { path: folder }),
        Choice::StartAtLogin(on) => service::set_start_at_login(on),
        Choice::Visible(visible) => change_menu_bar(|settings| settings.visible = visible),
        Choice::Icon(icon) => change_menu_bar(|settings| settings.icon = icon),
        Choice::Notifications { topic, on } => {
            change_menu_bar(|settings| settings.turn_notifications(topic, on))
        }
        Choice::Limit { tool, shown } => {
            change_menu_bar(|settings| settings.show_limit(tool, shown))
        }
        Choice::ShowLinks(shows) => {
            crate::menu_bar::show_links(shows);
            Ok(())
        }
        Choice::ShowCode => access::linking_code().map(|code| changes.code = Some(code)),
        Choice::CreateCode => {
            access::set_up(Group::New, &[]).map(|joined| changes.code = joined.new_code)
        }
        Choice::Link { code } => access::set_up(Group::Join(code.trim().into()), &[]).map(drop),
        Choice::LinkAgain => access::set_up(Group::Join(access::linking_code()?), &[]).map(drop),
        Choice::Unlink => access::unlink(),
        Choice::AddFolder { tier, folder } => add_folder(tier, folder),
        Choice::AddInbox => add_folder(Tier::Receive, access::default_inbox()?),
        Choice::RemoveFolder { tier, folder } => {
            save(Change::RemoveTransferFolder { path: folder, tier })
        }
        Choice::Start => start(false),
        Choice::RegisterAndStart => start(true),
        Choice::Quit(cancel_transfer) => {
            let mut quitting = QUITTING.lock().unwrap();
            *quitting = settings_runtime()?.block_on(installation::quit(cancel_transfer))?;
            changes.confirm_quit = !*quitting;
            Ok(())
        }
    }?;
    Ok(changes)
}

fn add_folder(tier: Tier, folder: String) -> Result<(), String> {
    let is_first = access::linked()?.roots(tier).is_empty();

    policy::load_policy().map_err(|error| error.message)?;
    access::change(tier, Some(&folder), true)?;

    if is_first {
        save(Change::permission(tier, true)?)
    } else {
        Ok(())
    }
}

fn save(change: Change) -> Result<(), String> {
    let _lock = policy::lock_policy().map_err(|error| error.message)?;

    if let Change::Permission {
        tier: Tier::Sessions,
        allow: true,
    } = change
    {
        private_folders::load().map_err(|error| {
            format!(
                "Fix the folders to leave out before sharing sessions. {}",
                error.message
            )
        })?;
    }
    change.save_locked()
}

pub fn change_menu_bar(change: impl FnOnce(&mut settings::Settings)) -> Result<(), String> {
    let _update = installation::editable()?;
    settings::change(change).map_err(|error| error.to_string())?;
    crate::menu_bar::reload_settings();
    Ok(())
}

static QUITTING: Mutex<bool> = Mutex::new(false);

pub fn start_on_open() {
    let quitting = QUITTING.lock().unwrap();
    if !*quitting
        && service::launch_agent().is_some()
        && !installation::legacy()
        && let Err(error) = start(false)
    {
        log::warning("Could not start the agent when opening FleetFrog", error);
    }
}

fn needs_registration() -> bool {
    match service::launch_agent() {
        Some(agent) => !window::can_start(agent.path) || installation::missing_cli(),
        None => matches!(crate::config::load_agent_config(), Ok(Some(_))),
    }
}

fn settings_runtime() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())
}

fn start(register: bool) -> Result<(), String> {
    if installation::legacy() {
        return Err("Reopen FleetFrog to switch to this app.".into());
    }
    let runtime = settings_runtime()?;
    if needs_registration() {
        if !register {
            return Err("Choose Register and start to use this copy of FleetFrog.".into());
        }
        let repair = installation::missing_cli();
        if repair {
            let _lock =
                policy::try_lock_policy().ok_or("FleetFrog is changing settings. Try again.")?;
            runtime.block_on(installation::replace_missing_cli())?;
        }
        LATEST.lock().unwrap().link_when_connected = true;
        let result = if repair {
            runtime.block_on(service::start())
        } else {
            let search_path = runtime.block_on(installation::login_path());
            runtime
                .block_on(service::install(Some(search_path)))
                .map(drop)
                .map_err(|_| {
                    "Couldn't register FleetFrog. Check your LaunchAgents folder and try again."
                        .to_owned()
                })
        };
        return result.inspect_err(|_| LATEST.lock().unwrap().link_when_connected = false);
    }
    runtime.block_on(service::start())
}

fn answer(choice: Option<&str>) -> String {
    let answer = choice.map_or(Ok(Changes::default()), |choice| {
        serde_json::from_str(choice)
            .map_err(|error| error.to_string())
            .and_then(apply)
            .inspect_err(|problem| log::warning("Could not make a change from Settings", problem))
    });
    let (result, problem) = match answer {
        Ok(result) => (result, None),
        Err(problem) => (Changes::default(), Some(problem)),
    };

    serde_json::to_string(&Answer {
        shown: Shown::now(problem),
        result,
    })
    .unwrap()
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::process::{Command, Stdio};

    use super::*;
    use crate::menu_bar::State;
    use crate::test_support::Sandbox;

    const FOLDER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src/app_settings");

    fn runs_alone(name: &str) -> bool {
        isolated(format!("app_settings::tests::{name}"))
    }

    pub(super) fn isolated(name: String) -> bool {
        const VARIABLE: &str = "FLEETFROG_APP_SETTINGS_TEST";

        if std::env::var(VARIABLE).as_ref() == Ok(&name) {
            return true;
        }

        let home = Sandbox::new();
        let search = crate::installed_programs::app_path(
            Some(std::ffi::OsStr::new("/usr/bin:/bin:/usr/sbin:/sbin")),
            std::path::Path::new(&home.path("")),
        );
        let search = std::iter::once(std::path::PathBuf::from(home.path("")))
            .chain(std::env::split_paths(&search));
        let output = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &name])
            .env(VARIABLE, &name)
            .env("PATH", std::env::join_paths(search).unwrap())
            .env("FLEETFROG_INSTANCE", "settings-test")
            .env("FLEETFROG_CONFIG_DIR", home.path("config"))
            .env("HOME", home.path(""))
            .env("SHELL", home.path("shell"))
            .env("XDG_STATE_HOME", home.path("state"))
            .output()
            .unwrap();

        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        false
    }

    fn after(choice: &str) -> serde_json::Value {
        serde_json::from_str(&answer(Some(choice))).unwrap()
    }

    #[test]
    fn the_window_and_the_app_read_each_others_messages() {
        if !runs_alone("the_window_and_the_app_read_each_others_messages") {
            return;
        }

        let home = Sandbox::new();
        let program = home.path("check");
        let source = |name: &str| format!("{FOLDER}/{name}.swift");
        let built = Command::new("xcrun")
            .args(["swiftc", "-parse-as-library", "-swift-version", "5"])
            .args(["-target", "arm64-apple-macosx14.0"])
            .args(["-import-objc-header", &format!("{FOLDER}/bridge.h")])
            .args(["-o", &program])
            .args(["CheckMessages", "SettingsFiles", "SettingsModel"].map(source))
            .args(["AppLocation", "SettingsSections", "SettingsWindow", "Setup"].map(source))
            .output()
            .unwrap();

        assert!(
            built.status.success(),
            "{}",
            String::from_utf8_lossy(&built.stderr)
        );

        let mut window = Command::new(program)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();

        window
            .stdin
            .take()
            .unwrap()
            .write_all(after(r#"{"icon":"mono"}"#).to_string().as_bytes())
            .unwrap();

        let output = window.wait_with_output().unwrap();
        let choices: Vec<Choice> = String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();

        assert!(output.status.success());
        assert_eq!(
            choices,
            [
                Choice::Permission {
                    tier: Tier::Management,
                    allow: false
                },
                Choice::Permission {
                    tier: Tier::Repositories,
                    allow: true
                },
                Choice::Permission {
                    tier: Tier::ContainerControl,
                    allow: false
                },
                Choice::Permission {
                    tier: Tier::ContainerCleanup,
                    allow: false
                },
                Choice::LeaveOut {
                    folder: "/Users/kermit/Pond \"2\"".into()
                },
                Choice::ShareAgain {
                    folder: "/Users/kermit/Lily pads".into()
                },
                Choice::StartAtLogin(false),
                Choice::Visible(true),
                Choice::Icon(IconStyle::Mono),
                Choice::Notifications {
                    topic: Topic::Alerts,
                    on: false
                },
                Choice::Notifications {
                    topic: Topic::Resets,
                    on: true
                },
                Choice::Limit {
                    tool: "codex".into(),
                    shown: true
                },
                Choice::ShowLinks(true),
                Choice::ShowCode,
                Choice::CreateCode,
                Choice::Link {
                    code: "a code".into()
                },
                Choice::LinkAgain,
                Choice::Unlink,
                Choice::AddFolder {
                    tier: Tier::Send,
                    folder: "/Users/kermit/Builds".into()
                },
                Choice::AddInbox,
                Choice::RemoveFolder {
                    tier: Tier::Receive,
                    folder: "/Users/kermit/FleetFrog Inbox".into()
                },
                Choice::Start,
                Choice::RegisterAndStart,
                Choice::Quit(false),
                Choice::Quit(true),
            ]
        );
    }

    #[test]
    fn turning_off_login_keeps_the_service_for_opening_the_app() {
        if !runs_alone("turning_off_login_keeps_the_service_for_opening_the_app") {
            return;
        }

        use std::os::unix::fs::PermissionsExt;
        use std::path::PathBuf;

        let home = PathBuf::from(crate::paths::home());
        let tool = home.join("launchctl");
        let calls = home.join("calls");
        let file = "net.fleetfrog.agent-settings-test.plist";
        let login = home.join("Library/LaunchAgents").join(file);
        let manual = home.join(".config/fleetfrog-settings-test").join(file);
        std::fs::write(&tool, "#!/bin/sh\necho \"$@\" >> \"$HOME/calls\"\n").unwrap();
        std::fs::set_permissions(tool, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::create_dir_all(login.parent().unwrap()).unwrap();
        std::fs::write(&login, "existing service").unwrap();

        let off = after(r#"{"startAtLogin":false}"#);
        assert_eq!(off["launchAgent"]["startAtLogin"], false);
        assert!(!login.exists());
        assert!(!calls.exists());
        start_on_open();
        let started = std::fs::read_to_string(&calls).unwrap();
        assert!(
            started
                .lines()
                .next()
                .unwrap()
                .ends_with(manual.to_str().unwrap())
        );
        assert!(started.contains("kickstart "));

        let on = after(r#"{"startAtLogin":true}"#);
        assert_eq!(on["launchAgent"]["startAtLogin"], true);
        assert_eq!(std::fs::read_to_string(&login).unwrap(), "existing service");
        assert!(!manual.exists());
        start_on_open();
        let calls = std::fs::read_to_string(calls).unwrap();
        let reopened = calls.strip_prefix(&started).unwrap();
        assert!(
            reopened
                .lines()
                .next()
                .unwrap()
                .ends_with(login.to_str().unwrap())
        );
        assert!(reopened.contains("kickstart "));
    }

    #[test]
    fn sessions_can_only_be_enabled_with_readable_exclusions() {
        if !runs_alone("sessions_can_only_be_enabled_with_readable_exclusions") {
            return;
        }
        let enable = r#"{"permission":{"tier":"sessions","allow":true}}"#;
        let disable = r#"{"permission":{"tier":"sessions","allow":false}}"#;
        after(disable);
        let folder = crate::paths::join(&crate::paths::home(), "Private");
        std::fs::create_dir(&folder).unwrap();
        let omitted = after(&serde_json::json!({"leaveOut":{"folder":folder}}).to_string());
        assert_eq!(omitted["permissions"]["sessions"]["on"], false);
        let enabled = after(enable);
        assert_eq!(enabled["permissions"]["sessions"]["on"], true);
        assert_eq!(enabled["leftOut"], serde_json::json!([folder]));
        after(disable);
        std::fs::write(crate::private_folders::list_path(), "{").unwrap();
        let refused = after(enable);
        assert_eq!(refused["permissions"]["sessions"]["on"], false);
        assert!(refused["problem"].is_string());
    }

    #[test]
    fn choices_are_saved_without_a_running_agent() {
        if !runs_alone("choices_are_saved_without_a_running_agent") {
            return;
        }

        let folder = crate::paths::home().trim_end_matches('/').to_string() + "/lily pads";

        std::fs::create_dir(&folder).unwrap();

        let refused = after(r#"{"permission":{"tier":"container-control","allow":true}}"#);

        assert_eq!(refused["problem"], "Turn on “Show containers” first.");
        assert_eq!(refused["permissions"]["container-control"]["on"], false);

        after(r#"{"permission":{"tier":"containers","allow":true}}"#);
        after(r#"{"permission":{"tier":"container-control","allow":true}}"#);
        after(&serde_json::json!({"leaveOut": {"folder": folder}}).to_string());
        after(r#"{"visible":false}"#);
        after(r#"{"notifications":{"topic":"Resets","on":true}}"#);

        let shown = after(r#"{"limit":{"tool":"codex","shown":true}}"#);

        assert_eq!(shown["problem"], serde_json::Value::Null);
        assert_eq!(shown["permissions"]["container-control"]["on"], true);
        assert_eq!(shown["leftOut"], serde_json::json!([folder]));
        assert_eq!(
            shown["menuBar"],
            serde_json::json!({
                "visible": false,
                "icon": "colour",
                "alerts": false,
                "resets": true,
                "limits": [{"tool": "codex", "name": "Codex", "shown": true}],
            })
        );

        let shared = after(&serde_json::json!({"shareAgain": {"folder": folder}}).to_string());

        assert_eq!(shared["leftOut"], serde_json::json!([]));
    }

    #[test]
    fn a_damaged_policy_is_named_and_never_replaced() {
        if !runs_alone("a_damaged_policy_is_named_and_never_replaced") {
            return;
        }

        let policy = policy::policy_path();

        std::fs::create_dir_all(crate::config::config_directory()).unwrap();
        std::fs::write(&policy, "{").unwrap();

        for tier in ["git", "sessions", "management"] {
            for allow in [true, false] {
                let choice = serde_json::json!({"permission": {"tier": tier, "allow": allow}});
                let shown = after(&choice.to_string());

                assert_eq!(shown["unreadablePermissions"], policy);
                assert_eq!(shown["permissions"][tier]["on"], false);
                assert!(shown["problem"].is_string());
                assert_eq!(std::fs::read_to_string(&policy).unwrap(), "{");
            }
        }
    }

    #[test]
    fn a_limit_turned_off_without_the_agent_is_still_offered() {
        if !runs_alone("a_limit_turned_off_without_the_agent_is_still_offered") {
            return;
        }

        let offered = |choice| after(choice)["menuBar"]["limits"].clone();
        let codex = |shown| serde_json::json!([{"tool": "codex", "name": "Codex", "shown": shown}]);

        assert_eq!(
            offered(r#"{"limit":{"tool":"codex","shown":true}}"#),
            codex(true)
        );
        assert_eq!(
            offered(r#"{"limit":{"tool":"codex","shown":false}}"#),
            codex(false)
        );

        follow(&State::without_agent());
        assert_eq!(offered(r#"{"visible":true}"#), codex(false));
    }

    #[test]
    fn machines_are_linked_and_folders_shared_without_a_running_agent() {
        if !runs_alone("machines_are_linked_and_folders_shared_without_a_running_agent") {
            return;
        }

        let folder = |name: &str| {
            let path = crate::paths::join(&crate::paths::home(), name);

            std::fs::create_dir(&path).unwrap();
            crate::paths::resolve_existing(&path).unwrap()
        };
        let (builds, exports) = (folder("Builds"), folder("Exports"));
        let add = |folder: &str| {
            after(&serde_json::json!({"addFolder": {"tier": "send", "folder": folder}}).to_string())
        };
        let remove = |folder: &str| {
            after(
                &serde_json::json!({"removeFolder": {"tier": "send", "folder": folder}})
                    .to_string(),
            )
        };
        let sends =
            |shown: &serde_json::Value| shown["permissions"]["send"]["on"].as_bool().unwrap();

        let pair_as = |machine: &str| {
            crate::config::save_agent_config(&crate::config::AgentConfig {
                machine_id: machine.into(),
                token: "test".into(),
                agent_url: "http://localhost".into(),
                certificate_pem: None,
            })
            .unwrap();
        };

        pair_as("00000000-0000-4000-8000-000000000001");
        assert!(add(&builds)["problem"].is_string());
        assert_eq!(after(r#""showCode""#)["files"]["linked"], false);

        let created = after(r#""createCode""#);
        let code = created["code"].as_str().unwrap().to_owned();

        assert_eq!(created["files"]["hasCode"], true);
        assert_eq!(after(r#""showCode""#)["code"], code);
        assert!(!answer(None).contains(&code));

        policy::change_policy(&[Tier::Send, Tier::Receive], &[]).unwrap();
        let without_folders = after(r#""showCode""#);
        assert!(!sends(&without_folders));
        assert_eq!(without_folders["permissions"]["receive"]["on"], false);

        let shared = add(&builds);
        assert_eq!(shared["files"]["send"], serde_json::json!([builds]));
        assert!(sends(&shared));

        after(r#"{"permission":{"tier":"send","allow":false}}"#);
        assert!(!sends(&add(&exports)));
        assert!(sends(&after(
            r#"{"permission":{"tier":"send","allow":true}}"#
        )));
        assert!(sends(&remove(&builds)));
        assert!(!sends(&remove(&exports)));

        let inbox = after(r#""addInbox""#);
        assert_eq!(inbox["files"]["receive"].as_array().unwrap().len(), 1);
        assert_eq!(inbox["permissions"]["receive"]["on"], true);

        std::fs::write(policy::policy_path(), "{").unwrap();
        assert!(add(&builds)["problem"].is_string());
        let kept = after(&serde_json::json!({"removeFolder": {"tier": "receive", "folder": inbox["files"]["receive"][0]}}).to_string());
        assert!(kept["problem"].is_string());
        assert_eq!(kept["files"]["receive"], inbox["files"]["receive"]);
        assert_eq!(std::fs::read_to_string(policy::policy_path()).unwrap(), "{");
        std::fs::remove_file(policy::policy_path()).unwrap();

        pair_as("00000000-0000-4000-8000-000000000002");
        let paired_again = after(r#""showCode""#);
        assert_eq!(paired_again["files"]["linked"], false);
        assert_eq!(paired_again["files"]["hasCode"], true);
        assert_eq!(access::link_group(), None);

        let rejoined = after(r#""linkAgain""#);
        assert_eq!(rejoined["files"]["linked"], true);
        assert_eq!(rejoined["files"]["receive"], inbox["files"]["receive"]);
        assert!(rejoined["code"].is_null());
        assert_eq!(after(r#""showCode""#)["code"], code);
        assert!(access::link_group().is_some());

        assert_ne!(after(r#""createCode""#)["code"], code);
        let moved = after(&serde_json::json!({"link": {"code": code}}).to_string());
        assert_eq!(moved["files"]["receive"], inbox["files"]["receive"]);
        assert_eq!(after(r#""showCode""#)["code"], code);

        assert_eq!(after(r#""unlink""#)["files"]["linked"], false);

        let mistyped = after(r#"{"link":{"code":"fft2_mistyped"}}"#);
        assert_eq!(
            mistyped["problem"],
            "That code didn't work. Copy the current code from a linked machine."
        );
        assert_eq!(mistyped["files"]["linked"], false);

        let joined =
            after(&serde_json::json!({"link": {"code": format!(" {code}\n")}}).to_string());
        assert_eq!(joined["files"]["linked"], true);
        assert!(joined["code"].is_null());

        std::fs::write(access::file(), "{").unwrap();
        assert_eq!(
            after(r#""showCode""#)["files"]["unreadable"],
            access::file()
        );
    }
}
