use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::{Notify, watch};
use tokio::task::JoinHandle;
use url::Url;

use super::messages::{Alert, HubState, LIMIT_TOOLS, Machine, Reset, Snapshot};
use super::settings::{self, Dashboard, IconStyle, Settings, Topic};
use super::supervisor;
use crate::cancel::Cancel;
use crate::config::load_agent_config;
use crate::frog::LONG_WITHOUT_HUB;
use crate::installed_app;
use crate::log;
use crate::protocol::{ActionRequest, MenuBarAccount, MenuBarAlert, MenuBarReset};
use crate::time::Utc;

#[derive(Clone, Debug, PartialEq)]
enum Work {
    Update {
        version: String,
    },
    Measure,
    Action {
        verb: &'static str,
        checkout: Option<String>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Menu {
    Frog,
    Limits,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct State {
    pub settings: Settings,
    pub open_menu: Option<Menu>,
    pub shows_links: bool,
    pub linked_machines: Option<Vec<String>>,
    pub wants_refresh: bool,
    pub machine: Machine,
    pub limits: Vec<MenuBarAccount>,
    pub alerts: Option<Vec<MenuBarAlert>>,
    pub resets: Option<Vec<MenuBarReset>>,
    pub hub_address: String,
    pub trying_app_update: bool,
    last_heard: Option<Utc>,
    unreachable_since: Option<Instant>,
    work: Vec<(u64, Work)>,
}

impl State {
    pub fn dashboard(&self) -> Option<&str> {
        self.settings
            .dashboard
            .as_ref()
            .filter(|dashboard| dashboard.hub == host_of(&self.hub_address))
            .map(|dashboard| dashboard.address.as_str())
    }

    pub fn wants_reading(&self) -> bool {
        self.settings.runs() || self.shows_links
    }

    pub fn snapshot(&self) -> Snapshot {
        let dashboard = self.dashboard();

        Snapshot {
            visible: self.settings.visible,
            management: crate::management::enabled(),
            icon: self.settings.icon,
            hub: self.hub(),
            activity: describe_work(&self.work)
                .or_else(|| self.trying_app_update.then(|| "Finishing an update".into())),
            machine: self.machine.clone(),
            limits: self.limits.clone(),
            refreshing: self.hub() == HubState::Connected
                && (self.wants_refresh || self.limits.iter().any(|account| account.checking)),
            shown_limits: LIMIT_TOOLS
                .into_iter()
                .filter(|tool| self.settings.shown_limits.contains(*tool))
                .map(String::from)
                .collect(),
            alerts: self.alerts.as_ref().map(|alerts| {
                alerts
                    .iter()
                    .map(|alert| Alert {
                        id: alert.id.clone(),
                        title: alert.title.clone(),
                        detail: alert.detail.clone(),
                        address: dashboard.map(|dashboard| {
                            format!("{}{}", dashboard.trim_end_matches('/'), alert.path)
                        }),
                        notify: self.should_notify(Topic::Alerts, &alert.id),
                    })
                    .collect()
            }),
            resets: self
                .resets
                .iter()
                .flatten()
                .map(|reset| Reset {
                    reset: reset.clone(),
                    notify: self.should_notify(Topic::Resets, &reset.id),
                })
                .collect(),
            notifies_about: Topic::ALL
                .into_iter()
                .filter(|topic| self.settings.notifies_about(*topic))
                .collect(),
            unseen_alert: self
                .alert_ids()
                .any(|alert| !self.settings.seen_alerts.contains(alert)),
            dashboard: dashboard.map(String::from),
            hub_name: host_of(dashboard.unwrap_or(&self.hub_address)),
            agent_process: std::process::id(),
            linked_machines: self.linked_machines.clone(),
        }
    }

    pub fn without_agent() -> Snapshot {
        let state = Self {
            settings: settings::load(),
            machine: Machine {
                name: crate::machine::hostname(),
                ..Machine::default()
            },
            hub_address: load_agent_config()
                .ok()
                .flatten()
                .map(|config| config.agent_url)
                .unwrap_or_default(),
            ..Self::default()
        };

        Snapshot {
            hub: HubState::NotRunning,
            ..state.snapshot()
        }
    }

    fn alert_ids(&self) -> impl Iterator<Item = &String> {
        self.alerts.iter().flatten().map(|alert| &alert.id)
    }

    fn listed(&self, topic: Topic) -> BTreeSet<String> {
        match topic {
            Topic::Alerts => self.alert_ids().cloned().collect(),
            Topic::Resets => {
                let resets = self.resets.iter().flatten();

                resets.map(|reset| reset.id.clone()).collect()
            }
        }
    }

    fn waits_for_first(&self, topic: Topic) -> bool {
        self.settings.notifies_about(topic) && self.settings.notified(topic).is_none()
    }

    fn should_notify(&self, topic: Topic, id: &String) -> bool {
        self.settings.notifies_about(topic)
            && self
                .settings
                .notified(topic)
                .is_some_and(|notified| !notified.contains(id))
    }

    fn hub(&self) -> HubState {
        match (self.unreachable_since, self.last_heard) {
            (Some(since), last_heard) => HubState::Unreachable {
                last_heard,
                for_long: since.elapsed() >= LONG_WITHOUT_HUB,
            },
            (None, Some(_)) => HubState::Connected,
            (None, None) => HubState::Connecting,
        }
    }

    pub fn shows_limits(&self) -> bool {
        self.settings.visible && !self.settings.shown_limits.is_empty()
    }

    pub fn until_unreachable_for_long(&self) -> Option<Duration> {
        self.unreachable_since
            .map(|since| LONG_WITHOUT_HUB.saturating_sub(since.elapsed()))
            .filter(|left| !left.is_zero())
    }
}

#[derive(Default)]
struct Shared {
    state: watch::Sender<State>,
    visibility: Notify,
    outdated: Notify,
    next_work: AtomicU64,
    stopping: Cancel,
    supervisor: Mutex<Option<JoinHandle<()>>>,
}

#[derive(Clone, Default)]
pub struct MenuBar(Arc<Shared>);

pub struct ShownWork {
    menu_bar: MenuBar,
    id: u64,
}

impl Drop for ShownWork {
    fn drop(&mut self) {
        self.menu_bar
            .update(|state| state.work.retain(|(id, _)| *id != self.id));
    }
}

impl MenuBar {
    pub fn start(hub_address: &str, installed: Option<PathBuf>) -> Self {
        let menu_bar = Self::default();

        menu_bar.update(|state| {
            state.settings = settings::load();
            state.hub_address = hub_address.into();
            state.trying_app_update = installed
                .as_deref()
                .is_some_and(|program| installed_app::around(program).is_some());
        });

        let supervisor = tokio::spawn(supervisor::supervise(
            menu_bar.clone(),
            installed,
            menu_bar.0.stopping.clone(),
        ));

        *menu_bar.0.supervisor.lock().unwrap() = Some(supervisor);
        menu_bar
    }

    pub async fn stop(&self) {
        self.0.stopping.cancel();

        let supervisor = self.0.supervisor.lock().unwrap().take();

        if let Some(supervisor) = supervisor {
            let _ = supervisor.await;
        }
    }

    pub fn subscribe(&self) -> watch::Receiver<State> {
        self.0.state.subscribe()
    }

    pub fn update(&self, change: impl FnOnce(&mut State)) {
        self.0.state.send_if_modified(|state| {
            let before = state.clone();

            change(state);
            *state != before
        });
    }

    pub fn visible(&self) -> Option<bool> {
        Some(self.0.state.borrow().settings.visible)
    }

    pub fn runs(&self) -> bool {
        self.0.state.borrow().settings.runs()
    }

    pub fn set_visible(&self, visible: bool) {
        self.change_settings(|settings| settings.visible = visible);
    }

    pub fn set_icon(&self, icon: IconStyle) {
        self.change_settings(|settings| settings.icon = icon);
    }

    pub fn set_dashboard(&self, address: String) {
        let hub = host_of(&self.0.state.borrow().hub_address);

        self.change_settings(|settings| settings.dashboard = Some(Dashboard { hub, address }));
    }

    pub fn open_menu(&self, menu: Option<Menu>) {
        self.update(|state| {
            state.open_menu = menu;
            state.wants_refresh |= menu.is_some();
        });
        self.see_alerts();
    }

    pub fn show_links(&self, shows: bool) {
        self.update(|state| state.shows_links = shows);

        if shows {
            self.0.outdated.notify_one();
        }
    }

    pub fn show_linked_machines(&self, machines: Option<Vec<String>>) {
        self.update(|state| state.linked_machines = machines);
    }

    pub fn refresh_limits(&self) {
        self.update(|state| state.wants_refresh = true);
    }

    pub fn finish_reading(&self, refreshed: bool, limits: Option<&[MenuBarAccount]>) {
        self.update(|state| {
            state.wants_refresh &= !refreshed;

            match limits {
                Some(limits) => state.limits = limits.to_vec(),
                None => {
                    for account in &mut state.limits {
                        account.checking = false;
                    }
                }
            }
        });
    }

    pub fn show_news(&self, alerts: Vec<MenuBarAlert>, resets: Vec<MenuBarReset>) {
        self.update(|state| {
            state.alerts = Some(alerts);
            state.resets = Some(resets);
        });
        self.see_alerts();
        Topic::ALL
            .into_iter()
            .for_each(|topic| self.start_notifying(topic));
    }

    pub fn set_notifications(&self, topic: Topic, on: bool) {
        self.change_settings(|settings| settings.turn_notifications(topic, on));
        self.0.outdated.notify_one();
    }

    pub fn show_limit(&self, tool: String, shown: bool) {
        self.change_settings(|settings| settings.show_limit(tool, shown));
        self.0.outdated.notify_one();
    }

    fn start_notifying(&self, topic: Topic) {
        let already_listed = {
            let state = self.0.state.borrow();

            if !state.waits_for_first(topic) {
                return;
            }

            state.listed(topic).into_iter().collect()
        };

        self.change_settings(|settings| *settings.notified_mut(topic) = Some(already_listed));
    }

    pub fn record_notified(&self, topic: Topic, ids: Vec<String>) {
        let listed = self.0.state.borrow().listed(topic);

        self.change_settings(|settings| settings.record_notified(topic, ids, &listed));
    }

    pub fn see(&self, alerts: Vec<String>) {
        self.change_settings(|settings| settings.seen_alerts.extend(alerts));
    }

    fn see_alerts(&self) {
        let seen = {
            let state = self.0.state.borrow();

            if state.open_menu != Some(Menu::Frog) || !state.snapshot().unseen_alert {
                return;
            }

            state.alert_ids().cloned().collect()
        };

        self.change_settings(|settings| settings.seen_alerts = seen);
    }

    pub fn reload_settings(&self) {
        self.apply(settings::load());
    }

    pub fn reload_changed_settings(&self) {
        self.reload_settings();
        self.0.outdated.notify_one();
    }

    fn change_settings(&self, change: impl FnOnce(&mut Settings)) {
        match settings::change(change) {
            Ok(settings) => self.apply(settings),
            Err(error) => log::warning("Could not save the menu bar settings", error),
        }
    }

    fn apply(&self, settings: Settings) {
        let before = self.visible();

        self.update(|state| state.settings = settings);

        if self.visible() != before {
            self.0.visibility.notify_one();
        }
    }

    pub async fn visibility_changed(&self) {
        self.0.visibility.notified().await;
    }

    pub fn heard_from_hub(&self) {
        self.update(|state| {
            state.last_heard = Some(Utc::now());
            state.unreachable_since = None;
        });
    }

    pub fn lost_hub(&self) {
        self.update(|state| {
            state.unreachable_since.get_or_insert_with(Instant::now);
        });
    }

    pub fn forget_readings(&self) {
        self.update(|state| {
            state.limits.clear();
            state.linked_machines = None;
            state.alerts = None;
            state.resets = None;
        });
        self.0.outdated.notify_one();
    }

    pub async fn reading_outdated(&self) {
        self.0.outdated.notified().await;
    }

    pub fn show_action(&self, request: &ActionRequest) -> ShownWork {
        self.show(Work::Action {
            verb: verb(request),
            checkout: checkout(request).map(String::from),
        })
    }

    pub fn show_update(&self, version: &str) -> ShownWork {
        self.show(Work::Update {
            version: version.into(),
        })
    }

    pub fn show_measuring(&self) -> ShownWork {
        self.show(Work::Measure)
    }

    fn show(&self, work: Work) -> ShownWork {
        let id = self.0.next_work.fetch_add(1, Ordering::Relaxed);

        self.update(|state| state.work.push((id, work)));
        ShownWork {
            menu_bar: self.clone(),
            id,
        }
    }
}

fn host_of(address: &str) -> String {
    let Ok(url) = Url::parse(address) else {
        return String::new();
    };
    let host = url.host_str().unwrap_or_default();

    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.into(),
    }
}

const ANY_ACTION: &str = "Working on";

fn verb(request: &ActionRequest) -> &'static str {
    match request {
        ActionRequest::Fetch { .. } => "Fetching",
        ActionRequest::Pull { .. } | ActionRequest::FastForward { .. } => "Pulling",
        ActionRequest::Clone { .. } => "Cloning",
        ActionRequest::Archive { .. } => "Archiving",
        ActionRequest::Unarchive { .. } => "Unarchiving",
        ActionRequest::ClearRebuildable { .. } => "Clearing build files from",
        _ => ANY_ACTION,
    }
}

fn checkout(request: &ActionRequest) -> Option<&str> {
    match request {
        ActionRequest::Fetch { path }
        | ActionRequest::Pull { path, .. }
        | ActionRequest::FastForward { path, .. }
        | ActionRequest::Clone {
            destination: path, ..
        }
        | ActionRequest::Switch { path, .. }
        | ActionRequest::Stash { path }
        | ActionRequest::Discard { path }
        | ActionRequest::DeleteBranches { path, .. }
        | ActionRequest::RemoveWorktree { path, .. }
        | ActionRequest::DropStashes { path, .. }
        | ActionRequest::ShareArchive { path, .. }
        | ActionRequest::RestoreArchive { path, .. }
        | ActionRequest::Archive { path }
        | ActionRequest::Unarchive { path }
        | ActionRequest::ClearRebuildable { path, .. }
        | ActionRequest::Trash { path, .. }
        | ActionRequest::Delete { path, .. } => Some(path),
        ActionRequest::DeleteArchive { .. }
        | ActionRequest::Restore { .. }
        | ActionRequest::Purge { .. } => None,
    }
}

fn describe_work(work: &[(u64, Work)]) -> Option<String> {
    let mut verbs = BTreeSet::new();
    let mut checkouts = BTreeSet::new();
    let mut unnamed = 0;
    let mut measuring = false;

    for (_, work) in work {
        match work {
            Work::Update { version } => return Some(format!("Updating to {version}")),
            Work::Measure => measuring = true,
            Work::Action { verb, checkout } => {
                verbs.insert(*verb);

                match checkout {
                    Some(checkout) => {
                        checkouts.insert(checkout);
                    }
                    None => unnamed += 1,
                }
            }
        }
    }

    let verb = match verbs.len() {
        0 => return measuring.then(|| "Measuring disk use".into()),
        1 => verbs.first()?,
        _ => ANY_ACTION,
    };

    Some(match checkouts.len() + unnamed {
        1 => format!("{verb} 1 repository"),
        count => format!("{verb} {count} repositories"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn alert(state: &State) -> Alert {
        state.snapshot().alerts.unwrap().remove(0)
    }

    fn account(checking: bool) -> MenuBarAccount {
        MenuBarAccount {
            tool: "codex".into(),
            plan: None,
            read_at: Utc::now(),
            checking,
            windows: Vec::new(),
        }
    }

    fn activity(menu_bar: &MenuBar) -> Option<String> {
        menu_bar.0.state.borrow().snapshot().activity
    }

    fn fetch(path: &str) -> ActionRequest {
        ActionRequest::Fetch { path: path.into() }
    }

    #[test]
    fn the_status_names_the_work_until_it_ends() {
        let menu_bar = MenuBar::default();
        let measuring = menu_bar.show_measuring();

        assert_eq!(activity(&menu_bar).as_deref(), Some("Measuring disk use"));

        let clearing = menu_bar.show_action(&ActionRequest::ClearRebuildable {
            path: "/code/orchard".into(),
            folders: Vec::new(),
        });

        assert_eq!(
            activity(&menu_bar).as_deref(),
            Some("Clearing build files from 1 repository")
        );
        drop((clearing, measuring));

        let orchard = menu_bar.show_action(&fetch("/code/orchard"));
        let nursery = menu_bar.show_action(&fetch("/code/nursery"));

        assert_eq!(
            activity(&menu_bar).as_deref(),
            Some("Fetching 2 repositories")
        );

        let stash = menu_bar.show_action(&ActionRequest::Stash {
            path: "/code/orchard".into(),
        });

        assert_eq!(
            activity(&menu_bar).as_deref(),
            Some("Working on 2 repositories")
        );

        let update = menu_bar.show_update("1.5.0");

        assert_eq!(activity(&menu_bar).as_deref(), Some("Updating to 1.5.0"));
        drop((update, stash, nursery));
        assert_eq!(
            activity(&menu_bar).as_deref(),
            Some("Fetching 1 repository")
        );
        drop(orchard);
        assert_eq!(activity(&menu_bar), None);
    }

    #[test]
    fn a_dashboard_address_belongs_to_the_hub_that_gave_it() {
        let mut state = State {
            hub_address: "wss://frog:secret@hub.example.test:7421".into(),
            ..State::default()
        };

        assert_eq!(state.snapshot().hub_name, "hub.example.test:7421");

        state.settings.dashboard = Some(Dashboard {
            hub: "hub.example.test:7421".into(),
            address: "https://frogs.example.test".into(),
        });
        assert_eq!(
            state.snapshot().dashboard.as_deref(),
            Some("https://frogs.example.test")
        );
        assert_eq!(state.snapshot().hub_name, "frogs.example.test");

        state.hub_address = "wss://new.example.test:7421".into();
        assert_eq!(state.snapshot().dashboard, None);
        assert_eq!(state.snapshot().hub_name, "new.example.test:7421");
    }

    #[test]
    fn an_alert_opens_the_dashboard_where_the_hub_says() {
        let mut state = State {
            hub_address: "wss://hub.example.test:7421".into(),
            alerts: Some(vec![MenuBarAlert {
                id: "disk".into(),
                title: "Orchard's disk is nearly full".into(),
                detail: "96% full.".into(),
                path: "/alerts?alert=disk".into(),
            }]),
            ..State::default()
        };

        assert_eq!(alert(&state).address, None);
        assert!(state.snapshot().unseen_alert);

        state.settings.seen_alerts = vec!["disk".into()];
        state.settings.dashboard = Some(Dashboard {
            hub: "hub.example.test:7421".into(),
            address: "https://frogs.example.test".into(),
        });
        assert_eq!(
            alert(&state).address.as_deref(),
            Some("https://frogs.example.test/alerts?alert=disk")
        );
        assert!(!state.snapshot().unseen_alert);
    }

    #[test]
    fn opening_a_providers_limits_checks_them_and_leaves_alerts_unseen() {
        let menu_bar = MenuBar::default();

        menu_bar.update(|state| {
            state.alerts = Some(vec![MenuBarAlert {
                id: "disk".into(),
                title: String::new(),
                detail: String::new(),
                path: String::new(),
            }]);
        });
        menu_bar.open_menu(Some(Menu::Limits));

        let state = menu_bar.0.state.borrow();

        assert!(state.wants_refresh);
        assert!(state.snapshot().unseen_alert);
    }

    #[test]
    fn limits_are_refreshing_until_every_machine_has_answered() {
        let menu_bar = MenuBar::default();
        let refreshing = || menu_bar.0.state.borrow().snapshot().refreshing;
        let answer = |checking| menu_bar.finish_reading(true, Some(&[account(checking)]));

        menu_bar.open_menu(Some(Menu::Frog));
        assert!(!refreshing());
        menu_bar.heard_from_hub();
        assert!(refreshing());
        answer(true);
        assert!(refreshing());
        answer(false);
        assert!(!refreshing());
        menu_bar.refresh_limits();
        assert!(refreshing());
        menu_bar.open_menu(None);
        assert!(refreshing());
        menu_bar.lost_hub();
        assert!(!refreshing());
    }

    #[test]
    fn a_failed_read_keeps_the_limits_and_stops_showing_a_refresh() {
        let menu_bar = MenuBar::default();

        menu_bar.heard_from_hub();
        menu_bar.finish_reading(false, Some(&[account(true)]));
        assert!(menu_bar.0.state.borrow().snapshot().refreshing);
        menu_bar.finish_reading(false, None);

        let snapshot = menu_bar.0.state.borrow().snapshot();

        assert_eq!(snapshot.limits.len(), 1);
        assert!(!snapshot.refreshing);
    }

    #[test]
    fn the_hub_is_unreachable_for_long_after_three_minutes() {
        let menu_bar = MenuBar::default();
        let hub = || menu_bar.0.state.borrow().snapshot().hub;

        assert_eq!(hub(), HubState::Connecting);
        menu_bar.heard_from_hub();
        assert_eq!(hub(), HubState::Connected);
        menu_bar.lost_hub();
        assert!(matches!(
            hub(),
            HubState::Unreachable {
                last_heard: Some(_),
                for_long: false
            }
        ));

        menu_bar.update(|state| {
            state.unreachable_since = state
                .unreachable_since
                .and_then(|since| since.checked_sub(LONG_WITHOUT_HUB));
        });
        menu_bar.lost_hub();
        assert!(matches!(
            hub(),
            HubState::Unreachable { for_long: true, .. }
        ));
        menu_bar.heard_from_hub();
        assert_eq!(hub(), HubState::Connected);
    }

    #[test]
    fn an_alert_notifies_once_and_only_if_it_starts_after_notifications_are_on() {
        fn read(state: &mut State, ids: &[&str]) -> Vec<String> {
            let alert = |id: &&str| MenuBarAlert {
                id: (*id).into(),
                title: String::new(),
                detail: String::new(),
                path: String::new(),
            };

            state.alerts = Some(ids.iter().map(alert).collect());

            if state.waits_for_first(Topic::Alerts) {
                state.settings.notified_alerts = Some(state.alert_ids().cloned().collect());
            }

            let new = state.snapshot().alerts.into_iter().flatten();

            new.filter(|alert| alert.notify)
                .map(|alert| alert.id)
                .collect()
        }

        let mut state = State::default();

        state.settings.turn_notifications(Topic::Alerts, true);
        assert!(read(&mut state, &["disk"]).is_empty());

        let new = read(&mut state, &["disk", "offline"]);

        assert_eq!(new, ["offline"]);
        state
            .settings
            .record_notified(Topic::Alerts, new, &BTreeSet::new());
        assert!(read(&mut state, &["disk", "offline"]).is_empty());
        assert!(read(&mut state, &[]).is_empty());
        assert!(read(&mut state, &["disk", "offline"]).is_empty());

        state.settings.turn_notifications(Topic::Alerts, false);
        assert!(read(&mut state, &["backup"]).is_empty());
        state.settings.turn_notifications(Topic::Alerts, true);
        assert!(read(&mut state, &["backup"]).is_empty());
    }

    #[test]
    fn each_kind_of_notification_is_turned_on_by_itself() {
        let reset = |id: &str| MenuBarReset {
            account_number: None,
            id: id.into(),
            tool: "codex".into(),
            kind: "early".into(),
            limits: vec!["Week".into()],
            every_limit: true,
            next_reset_at: None,
        };
        let mut state = State {
            alerts: Some(vec![MenuBarAlert {
                id: "disk".into(),
                title: String::new(),
                detail: String::new(),
                path: String::new(),
            }]),
            resets: Some(vec![reset("monday"), reset("tuesday")]),
            ..State::default()
        };
        let notifying = |state: &State| -> Vec<_> {
            let resets = state.snapshot().resets.into_iter();

            resets.map(|reset| reset.notify).collect()
        };

        state.settings.turn_notifications(Topic::Resets, true);
        assert_eq!(notifying(&state), [false, false]);
        state.settings.notified_resets = Some(vec!["monday".into()]);

        assert_eq!(notifying(&state), [false, true]);
        assert!(!alert(&state).notify);
        assert_eq!(
            state.snapshot().notifies_about,
            BTreeSet::from([Topic::Resets])
        );
    }
}
