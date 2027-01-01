use std::cell::{Cell, OnceCell, RefCell};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use block2::DynBlock;
use dispatch2::DispatchQueue;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSApplicationDelegate, NSColor, NSFont, NSMenu,
    NSMenuDelegate, NSMenuItem, NSWorkspace,
    NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification,
};
use objc2_foundation::{NSDictionary, NSNotification, NSObject, NSString, NSURL, ns_string};
use objc2_user_notifications::{
    UNNotification, UNNotificationPresentationOptions, UNNotificationResponse,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

use super::agent_socket;
use super::drawing::{Mood, Text, alert_mark};
use super::frog_item::Icon;
use super::launch::OPENED_BY_AGENT;
use super::limits_footer::LimitsFooter;
use super::local_time::describe_locally;
use super::menu_bar_items::{MenuBarItems, MenuBarMenus};
use super::messages::{Alert, Build, Event, HubState, Snapshot};
use super::notifications::{self, MOST_SHOWN_SEPARATELY, Notifications};
use super::rows::{self, RowView};
use super::settings;
use super::state::State;
use super::wording::{self, Row};
use crate::app_settings;
use crate::installed_app;
use crate::time::Utc;

const ALERT_TEXT_WIDTH: f64 = 256.0;
const IMAGE_ALWAYS_VISIBLE: isize = 1;

fn fit(text: &str, font: &NSFont) -> String {
    wording::shorten(text, ALERT_TEXT_WIDTH, |text| {
        Text::new(text, font, &NSColor::labelColor()).width()
    })
}

fn mark_as_alert(item: &NSMenuItem) {
    item.setImage(Some(&alert_mark()));

    if item.respondsToSelector(sel!(setPreferredImageVisibility:)) {
        let _: () = unsafe { msg_send![item, setPreferredImageVisibility: IMAGE_ALWAYS_VISIBLE] };
    }
}

static AGENT: Mutex<Option<UnixStream>> = Mutex::new(None);
static OPENED_BY_PERSON: AtomicBool = AtomicBool::new(false);
static OPENED: OnceLock<Instant> = OnceLock::new();
static SHOWS_LINKS: AtomicBool = AtomicBool::new(false);
const LONGEST_WAIT_FOR_CLICK: Duration = Duration::from_secs(10);
const LONGEST_WITHOUT_AGENT: Duration = Duration::from_secs(10);
const LONGEST_FIRST_CONNECTION: Duration = Duration::from_secs(2);
const RECONNECT_EVERY: Duration = Duration::from_millis(500);

struct Shown {
    menu: Retained<NSMenu>,
    rows: RefCell<Vec<Retained<RowView>>>,
    limits_footer: OnceCell<LimitsFooter>,
    opens_dashboard: Cell<bool>,
    alerts: RefCell<Vec<Alert>>,
    open_menu: RefCell<Option<Retained<NSMenu>>>,
    snapshot: RefCell<Option<Snapshot>>,
    items: RefCell<Option<MenuBarItems>>,
    notifications: Notifications,
}

thread_local! {
    static CONTROLLER: OnceCell<Retained<Controller>> = const { OnceCell::new() };
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Shown]
    struct Controller;

    unsafe impl NSObjectProtocol for Controller {}

    unsafe impl NSMenuDelegate for Controller {
        #[unsafe(method(menuNeedsUpdate:))]
        fn menu_needs_update(&self, menu: &NSMenu) {
            self.refresh_menu(menu);
        }

        #[unsafe(method(menuWillOpen:))]
        fn menu_will_open(&self, menu: &NSMenu) {
            self.ivars().open_menu.replace(Some(menu.retain()));
            send(if self.is_frogs(menu) {
                Event::Opened
            } else {
                Event::OpenedLimits
            });
        }

        #[unsafe(method(menuDidClose:))]
        fn menu_did_close(&self, _: &NSMenu) {
            self.ivars().open_menu.take();
            send(Event::Closed);
        }
    }

    unsafe impl NSApplicationDelegate for Controller {
        #[unsafe(method(applicationDidFinishLaunching:))]
        fn did_finish_launching(&self, notification: &NSNotification) {
            if was_opened_by_a_person(notification) {
                app_settings::check_location(self.mtm(), open_by_person);
            } else {
                follow_agent();
            }
        }

        #[unsafe(method(applicationShouldHandleReopen:hasVisibleWindows:))]
        fn should_handle_reopen(&self, _: &NSApplication, _: bool) -> bool {
            app_settings::check_location(self.mtm(), open_by_person);
            false
        }
    }

    unsafe impl UNUserNotificationCenterDelegate for Controller {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _: &UNUserNotificationCenter,
            _: &UNNotification,
            present: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            present.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn was_clicked(
            &self,
            _: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let opened = notifications::read(&response.notification());

            if let Some(address) = &opened.address {
                open_page(address);
                send(Event::OpenedAlerts(opened.alerts));
            }

            done.call(());
        }
    }

    impl Controller {
        #[unsafe(method(openDashboard:))]
        fn open_dashboard(&self, _: Option<&AnyObject>) {
            if let Some(Snapshot {
                dashboard: Some(address),
                ..
            }) = &*self.ivars().snapshot.borrow()
            {
                open_page(address);
            }
        }

        #[unsafe(method(openAlert:))]
        fn open_alert(&self, item: &NSMenuItem) {
            let chosen = usize::try_from(item.tag()).ok();
            let alerts = self.ivars().alerts.borrow();

            if let Some(address) = chosen
                .and_then(|chosen| alerts.get(chosen))
                .and_then(|alert| alert.address.as_deref())
            {
                open_page(address);
            }
        }

        #[unsafe(method(refreshLimits:))]
        fn refresh_limits(&self, _: Option<&AnyObject>) {
            send(Event::Refresh);
        }

        #[unsafe(method(openSettings:))]
        fn open_settings(&self, _: Option<&AnyObject>) {
            app_settings::open(self.mtm());
        }

        #[unsafe(method(displayOptionsChanged:))]
        fn display_options_changed(&self, _: &NSNotification) {
            self.refresh_items();
        }

        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn visibility_changed(
            &self,
            _: Option<&NSString>,
            _: Option<&AnyObject>,
            _: Option<&NSDictionary>,
            _: *mut std::ffi::c_void,
        ) {
            let Ok(items) = self.ivars().items.try_borrow() else {
                return;
            };
            let Some(items) = &*items else {
                return;
            };

            if !items.frog.is_visible() {
                hide(|settings| settings.visible = false);
            }

            for item in items.limits.iter().filter(|item| !item.is_visible()) {
                let tool = item.tool.clone();

                hide(|settings| settings.show_limit(tool, false));
            }
        }
    }
);

impl Controller {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let menu = NSMenu::new(mtm);
        let this = Self::alloc(mtm).set_ivars(Shown {
            menu: menu.clone(),
            rows: RefCell::default(),
            limits_footer: OnceCell::new(),
            opens_dashboard: Cell::new(false),
            alerts: RefCell::default(),
            open_menu: RefCell::default(),
            snapshot: RefCell::default(),
            items: RefCell::default(),
            notifications: Notifications::default(),
        });
        let controller: Retained<Self> = unsafe { msg_send![super(this), init] };

        menu.setAutoenablesItems(false);
        menu.setMinimumWidth(rows::WIDTH);
        menu.setDelegate(Some(ProtocolObject::from_ref(&*controller)));

        unsafe {
            NSWorkspace::sharedWorkspace()
                .notificationCenter()
                .addObserver_selector_name_object(
                    &controller,
                    sel!(displayOptionsChanged:),
                    Some(NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification),
                    None,
                );
        }

        controller
    }

    fn receive(&self, snapshot: Snapshot) {
        let state = self.ivars();
        let visible = snapshot.visible;

        app_settings::follow(&snapshot);
        state.notifications.follow(&snapshot, send);
        state.snapshot.replace(Some(snapshot));

        if !visible {
            let removed = state.items.take();

            drop(removed);
            self.leave_when_unused();
            return;
        }

        self.arrange_items();
        self.refresh_items();

        let open = state.open_menu.borrow().clone();

        if let Some(menu) = open {
            self.refresh_menu(&menu);
        }
    }

    fn is_frogs(&self, menu: &NSMenu) -> bool {
        std::ptr::eq(&*self.ivars().menu, menu)
    }

    fn arrange_items(&self) {
        let state = self.ivars();
        let snapshot = state.snapshot.borrow();
        let Some(Snapshot { shown_limits, .. }) = &*snapshot else {
            return;
        };

        if let Some(items) = &mut *state.items.borrow_mut() {
            items.remove_all_except(shown_limits);

            if items.has_all(shown_limits) {
                return;
            }
        }

        let before = state.items.take();

        drop(before);

        let items = MenuBarItems::new(
            self.mtm(),
            shown_limits,
            MenuBarMenus {
                frog: &state.menu,
                delegate: ProtocolObject::from_ref(self),
                target: self.retain().into_super(),
                refresh: sel!(refreshLimits:),
            },
        );

        state.items.replace(Some(items));
    }

    fn leave_when_unused(&self) {
        let state = self.ivars();

        let notifies = state
            .snapshot
            .borrow()
            .as_ref()
            .is_some_and(|snapshot| !snapshot.notifies_about.is_empty());

        if state.items.borrow().is_none()
            && !app_settings::is_open()
            && !notifies
            && !settings::load().runs()
        {
            let left = left_to_wait_for_click();

            if left.is_zero() {
                std::process::exit(0);
            }

            std::thread::spawn(move || {
                std::thread::sleep(left);
                leave_when_unused();
            });
        }
    }

    fn refresh_items(&self) {
        let state = self.ivars();

        if let (Some(items), Some(snapshot)) = (&*state.items.borrow(), &*state.snapshot.borrow()) {
            let icon = Icon {
                style: snapshot.icon,
                mood: match snapshot.hub {
                    HubState::Unreachable { for_long: true, .. } | HubState::NotRunning => {
                        Mood::Unreachable
                    }
                    _ if snapshot.unseen_alert => Mood::Alert,
                    _ => Mood::Well,
                },
                busy: snapshot.activity.is_some(),
            };

            items
                .frog
                .show(self.mtm(), &icon, &wording::icon(snapshot, Utc::now()));

            for item in &items.limits {
                item.show(self.mtm(), snapshot);
            }
        }
    }

    fn refresh_menu(&self, menu: &NSMenu) {
        let state = self.ivars();
        let snapshot = state.snapshot.borrow();
        let Some(snapshot) = &*snapshot else {
            return;
        };

        if self.is_frogs(menu) {
            self.refresh_frogs_menu(snapshot);
        } else if let Some(items) = &*state.items.borrow()
            && let Some(item) = items.limits.iter().find(|item| item.opens(menu))
        {
            item.show_menu(self.mtm(), snapshot);
        }
    }

    fn refresh_frogs_menu(&self, snapshot: &Snapshot) {
        let state = self.ivars();
        let now = Utc::now();
        let rows = wording::rows(snapshot, now, describe_locally);
        let name_width = rows::name_width(&rows);
        let opens_dashboard = snapshot.dashboard.is_some();
        let alerts = snapshot.alerts.as_deref().unwrap_or_default();
        let same_items =
            state.opens_dashboard.get() == opens_dashboard && *state.alerts.borrow() == alerts;

        if let Some(freshness) = wording::freshness(snapshot, None, now) {
            self.limits_footer().show(&freshness);
        }

        if !same_items || !rows::show_in_place(&state.rows.borrow(), &rows, name_width) {
            self.fill_menu(rows, name_width, alerts, opens_dashboard);
        }
    }

    fn limits_footer(&self) -> &LimitsFooter {
        self.ivars()
            .limits_footer
            .get_or_init(|| LimitsFooter::new(self.mtm(), self, sel!(refreshLimits:)))
    }

    fn fill_menu(&self, rows: Vec<Row>, name_width: f64, alerts: &[Alert], opens_dashboard: bool) {
        let state = self.ivars();
        let mtm = self.mtm();
        let menu = &state.menu;
        let shows_limits = rows.iter().any(|row| matches!(row, Row::Limit(_)));

        menu.removeAllItems();

        let views = rows::add_to_menu(mtm, menu, rows, name_width);

        if shows_limits {
            let item = NSMenuItem::new(mtm);

            item.setView(Some(self.limits_footer().view()));
            menu.addItem(&item);
        }

        if !alerts.is_empty() {
            menu.addItem(&NSMenuItem::separatorItem(mtm));
            self.add_alerts(alerts);
        }

        menu.addItem(&NSMenuItem::separatorItem(mtm));

        if opens_dashboard {
            menu.addItem(&self.command("Open FleetFrog", sel!(openDashboard:), ""));
        }

        menu.addItem(&self.command("Settings…", sel!(openSettings:), ","));
        state.rows.replace(views);
        state.alerts.replace(alerts.to_vec());
        state.opens_dashboard.set(opens_dashboard);
    }

    fn add_alerts(&self, alerts: &[Alert]) {
        let items = alerts
            .iter()
            .enumerate()
            .map(|(index, alert)| self.alert(index as isize, alert));

        if alerts.len() <= MOST_SHOWN_SEPARATELY {
            items.for_each(|item| self.ivars().menu.addItem(&item));
            return;
        }

        let list = NSMenu::new(self.mtm());
        let holder = NSMenuItem::new(self.mtm());

        list.setAutoenablesItems(false);
        items.for_each(|item| list.addItem(&item));
        holder.setTitle(&NSString::from_str(&format!("{} alerts", alerts.len())));
        mark_as_alert(&holder);
        holder.setSubmenu(Some(&list));
        self.ivars().menu.addItem(&holder);
    }

    fn alert(&self, index: isize, alert: &Alert) -> Retained<NSMenuItem> {
        let title = fit(&alert.title, &NSFont::menuFontOfSize(0.0));
        let detail = fit(&alert.detail, &NSFont::menuFontOfSize(11.0));
        let item = self.command(&title, sel!(openAlert:), "");

        if item.respondsToSelector(sel!(setSubtitle:)) {
            item.setSubtitle(Some(&NSString::from_str(&detail)));
        }

        let full = format!("{}\n{}", alert.title, alert.detail);

        item.setToolTip(Some(&NSString::from_str(&full)));
        item.setTag(index);
        mark_as_alert(&item);
        item.setEnabled(alert.address.is_some());
        item
    }

    fn command(&self, title: &str, action: objc2::runtime::Sel, key: &str) -> Retained<NSMenuItem> {
        let item = unsafe {
            NSMenuItem::initWithTitle_action_keyEquivalent(
                NSMenuItem::alloc(self.mtm()),
                &NSString::from_str(title),
                Some(action),
                &NSString::from_str(key),
            )
        };

        unsafe { item.setTarget(Some(self)) };
        item
    }
}

fn open_page(address: &str) {
    if let Some(url) = NSURL::URLWithString(&NSString::from_str(address)) {
        NSWorkspace::sharedWorkspace().openURL(&url);
    }
}

fn with_controller(act: impl FnOnce(&Controller)) {
    CONTROLLER.with(|controller| {
        if let Some(controller) = controller.get() {
            act(controller);
        }
    });
}

fn send(event: Event) {
    if let Some(agent) = &*AGENT.lock().unwrap() {
        let _ = write(agent, &event);
    }
}

fn hide(change: impl FnOnce(&mut settings::Settings)) {
    if let Err(error) = app_settings::change_menu_bar(change) {
        crate::log::error("Could not save the menu bar settings", error);
    }
}

fn write(mut agent: &UnixStream, event: &Event) -> std::io::Result<()> {
    agent.write_all(format!("{}\n", serde_json::to_string(event)?).as_bytes())
}

fn introduce(agent: &UnixStream, build: &Build) -> std::io::Result<()> {
    write(agent, &Event::Started(build.clone()))?;
    *AGENT.lock().unwrap() = Some(agent.try_clone()?);
    Ok(())
}

fn follow(agent: UnixStream) -> bool {
    let mut was_let_in = false;

    for line in BufReader::new(agent).lines().map_while(Result::ok) {
        match serde_json::from_str::<Snapshot>(&line) {
            Ok(snapshot) => {
                was_let_in = true;
                DispatchQueue::main().exec_async(move || {
                    autoreleasepool(|_| {
                        with_controller(|controller| controller.receive(snapshot));
                    });
                });
            }
            Err(error) => crate::log::error("The menu bar couldn't read the agent's state", error),
        }
    }

    was_let_in
}

fn stay_with_agent(build: &Build) {
    let mut lost = Instant::now();
    let mut was_let_in = false;

    loop {
        if let Ok(agent) = UnixStream::connect(agent_socket::path())
            && introduce(&agent, build).is_ok()
        {
            if SHOWS_LINKS.load(Ordering::Relaxed) {
                send(Event::ShowedLinks(true));
            }

            if !follow(agent) {
                app_settings::close_for_good();
                break;
            }

            was_let_in = true;
            lost = Instant::now();
        }

        if stays_without_agent(build) {
            let patience = if was_let_in {
                LONGEST_WITHOUT_AGENT
            } else {
                LONGEST_FIRST_CONNECTION
            };

            if lost.elapsed() >= patience {
                show_without_agent();
            }
        } else if lost.elapsed() >= LONGEST_WITHOUT_AGENT {
            break;
        }

        std::thread::sleep(RECONNECT_EVERY);
    }

    if !was_let_in {
        std::thread::sleep(left_to_wait_for_click());
    }

    std::process::exit(0);
}

fn stays_without_agent(build: &Build) -> bool {
    (OPENED_BY_PERSON.load(Ordering::Relaxed) || app_settings::is_open())
        && build.application.exists()
}

fn show_without_agent() {
    let snapshot = State::without_agent();

    DispatchQueue::main().exec_async(move || {
        autoreleasepool(|_| {
            with_controller(|controller| {
                if controller.ivars().snapshot.borrow().as_ref() != Some(&snapshot) {
                    controller.receive(snapshot);
                }
            });
        });
    });
}

fn follow_agent() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        let build = running_build();
        std::thread::spawn(move || stay_with_agent(&build));
    });
}

extern "C" fn open_by_person(start_service: bool) {
    let mtm = MainThreadMarker::new().unwrap();
    OPENED_BY_PERSON.store(true, Ordering::Relaxed);
    if start_service {
        std::thread::spawn(app_settings::start_on_open);
    }
    app_settings::open(mtm);
    follow_agent();
}

fn was_opened_by_a_person(launch: &NSNotification) -> bool {
    let is_default = launch
        .userInfo()
        .and_then(|about| about.objectForKey(ns_string!("NSApplicationLaunchIsDefaultLaunchKey")))
        .is_some_and(|value| unsafe { msg_send![&*value, boolValue] });

    is_default && std::env::var_os(OPENED_BY_AGENT).is_none()
}

pub fn show_links(shows: bool) {
    SHOWS_LINKS.store(shows, Ordering::Relaxed);
    send(Event::ShowedLinks(shows));
}

pub fn reload_settings() {
    send(Event::ReloadSettings);
}

pub fn leave_when_unused() {
    DispatchQueue::main().exec_async(|| {
        autoreleasepool(|_| with_controller(Controller::leave_when_unused));
    });
}

fn window_shortcuts(mtm: MainThreadMarker) -> Retained<NSMenu> {
    let main = NSMenu::new(mtm);
    let holder = NSMenuItem::new(mtm);
    let shortcuts = NSMenu::new(mtm);

    for (title, action, key) in [
        (ns_string!("Close"), sel!(performClose:), ns_string!("w")),
        (ns_string!("Cut"), sel!(cut:), ns_string!("x")),
        (ns_string!("Copy"), sel!(copy:), ns_string!("c")),
        (ns_string!("Paste"), sel!(paste:), ns_string!("v")),
        (ns_string!("Select All"), sel!(selectAll:), ns_string!("a")),
    ] {
        unsafe { shortcuts.addItemWithTitle_action_keyEquivalent(title, Some(action), key) };
    }

    holder.setSubmenu(Some(&shortcuts));
    main.addItem(&holder);
    main
}

fn left_to_wait_for_click() -> Duration {
    OPENED.get().map_or(Duration::ZERO, |opened| {
        LONGEST_WAIT_FOR_CLICK.saturating_sub(opened.elapsed())
    })
}

fn running_build() -> Build {
    let program = std::env::current_exe().unwrap_or_default();

    Build::of(installed_app::around(&program).unwrap_or(&program))
}

pub fn open() -> ExitCode {
    OPENED.get_or_init(Instant::now);

    let Some(mtm) = MainThreadMarker::new() else {
        return ExitCode::FAILURE;
    };
    let app = NSApplication::sharedApplication(mtm);

    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    app.setMainMenu(Some(&window_shortcuts(mtm)));
    CONTROLLER.with(|controller| controller.get_or_init(|| Controller::new(mtm)).clone());

    with_controller(|controller| {
        notifications::answer_clicks(ProtocolObject::from_ref(controller));
        app.setDelegate(Some(ProtocolObject::from_ref(controller)));
    });
    app.run();
    ExitCode::SUCCESS
}
