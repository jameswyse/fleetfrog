use std::cell::{Cell, OnceCell, RefCell};
use std::io::{BufRead, Write};
use std::os::fd::AsRawFd;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use block2::{DynBlock, RcBlock};
use dispatch2::DispatchQueue;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSColor, NSFont, NSMenu, NSMenuDelegate,
    NSMenuItem, NSWindowDelegate, NSWorkspace,
    NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification,
};
use objc2_foundation::{
    NSDictionary, NSNotification, NSObject, NSString, NSTimer, NSURL, ns_string,
};
use objc2_user_notifications::{
    UNNotification, UNNotificationPresentationOptions, UNNotificationResponse,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

use super::application;
use super::drawing::{Mood, Text, alert_mark};
use super::limits_footer::LimitsFooter;
use super::local_time::describe_locally;
use super::messages::{Alert, Event, HubState, Snapshot};
use super::notifications::{self, MOST_SHOWN_SEPARATELY, Notifications};
use super::rows::{self, RowView};
use super::settings_window::{Actions, SettingsWindow};
use super::status_item::{Icon, StatusItem};
use super::wording::{self, Row};
use crate::time::Utc;

const ALERT_TEXT_WIDTH: f64 = 256.0;
const IMAGE_ALWAYS_VISIBLE: isize = 1;
const MEASURE_MEMORY_SECONDS: f64 = 5.0;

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

static LEAVES_ONCE_CLICKED: AtomicBool = AtomicBool::new(false);
const LONGEST_WAIT_FOR_CLICK: Duration = Duration::from_secs(10);

struct OpenSettings {
    window: SettingsWindow,
    timer: Retained<NSTimer>,
}

impl Drop for OpenSettings {
    fn drop(&mut self) {
        self.timer.invalidate();
    }
}

struct State {
    menu: Retained<NSMenu>,
    rows: RefCell<Vec<Retained<RowView>>>,
    limits_footer: OnceCell<LimitsFooter>,
    opens_dashboard: Cell<bool>,
    alerts: RefCell<Vec<Alert>>,
    menu_open: Cell<bool>,
    snapshot: RefCell<Option<Snapshot>>,
    item: RefCell<Option<StatusItem>>,
    settings: RefCell<Option<OpenSettings>>,
    notifications: Notifications,
}

thread_local! {
    static CONTROLLER: OnceCell<Retained<Controller>> = const { OnceCell::new() };
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = State]
    struct Controller;

    unsafe impl NSObjectProtocol for Controller {}

    unsafe impl NSMenuDelegate for Controller {
        #[unsafe(method(menuNeedsUpdate:))]
        fn menu_needs_update(&self, _: &NSMenu) {
            self.refresh_menu();
        }

        #[unsafe(method(menuWillOpen:))]
        fn menu_will_open(&self, _: &NSMenu) {
            self.ivars().menu_open.set(true);
            send(Event::Opened);
        }

        #[unsafe(method(menuDidClose:))]
        fn menu_did_close(&self, _: &NSMenu) {
            self.ivars().menu_open.set(false);
            send(Event::Closed);
        }
    }

    unsafe impl NSWindowDelegate for Controller {
        #[unsafe(method(windowWillClose:))]
        fn window_will_close(&self, _: &NSNotification) {
            DispatchQueue::main().exec_async(|| {
                with_controller(|controller| {
                    controller.ivars().settings.take();
                    controller.leave_when_unused();
                });
            });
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

            if LEAVES_ONCE_CLICKED.load(Ordering::Relaxed) {
                leave_after(Duration::from_secs(1));
            }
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
            let mtm = self.mtm();
            let mut settings = self.ivars().settings.borrow_mut();
            let open = settings.get_or_insert_with(|| self.create_settings());

            if let Some(snapshot) = &*self.ivars().snapshot.borrow() {
                open.window.show(snapshot);
            }

            show_blocked();

            open.window.bring_forward(mtm);
        }

        #[unsafe(method(chooseVisible:))]
        fn choose_visible(&self, _: Option<&AnyObject>) {
            if let Some(open) = &*self.ivars().settings.borrow() {
                send(Event::ChoseVisible(open.window.chosen_visible()));
            }
        }

        #[unsafe(method(chooseIcon:))]
        fn choose_icon(&self, _: Option<&AnyObject>) {
            if let Some(open) = &*self.ivars().settings.borrow() {
                send(Event::ChoseIcon(open.window.chosen_icon()));
            }
        }

        #[unsafe(method(chooseNotifications:))]
        fn choose_notifications(&self, _: Option<&AnyObject>) {
            let state = self.ivars();

            if let Some(open) = &*state.settings.borrow()
                && let Some(snapshot) = &*state.snapshot.borrow()
            {
                let chosen = open.window.chosen_notifications();

                for topic in chosen.symmetric_difference(&snapshot.notifies_about) {
                    send(Event::ChoseNotifications(*topic, chosen.contains(topic)));
                }
            }
        }

        #[unsafe(method(allowNotifications:))]
        fn allow_notifications(&self, _: Option<&AnyObject>) {
            open_page(&format!(
                "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={}",
                application::identifier(),
            ));
        }

        #[unsafe(method(displayOptionsChanged:))]
        fn display_options_changed(&self, _: &NSNotification) {
            self.refresh_item();
        }

        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn visibility_changed(
            &self,
            _: Option<&NSString>,
            _: Option<&AnyObject>,
            _: Option<&NSDictionary>,
            _: *mut std::ffi::c_void,
        ) {
            let removed = self
                .ivars()
                .item
                .try_borrow()
                .is_ok_and(|item| item.as_ref().is_some_and(|item| !item.is_visible()));

            if removed {
                send(Event::ChoseVisible(false));
            }
        }
    }
);

impl Controller {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let menu = NSMenu::new(mtm);
        let this = Self::alloc(mtm).set_ivars(State {
            menu: menu.clone(),
            rows: RefCell::default(),
            limits_footer: OnceCell::new(),
            opens_dashboard: Cell::new(false),
            alerts: RefCell::default(),
            menu_open: Cell::new(false),
            snapshot: RefCell::default(),
            item: RefCell::default(),
            settings: RefCell::default(),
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

        state.notifications.follow(&snapshot, send);

        if let Some(open) = &*state.settings.borrow() {
            open.window.show(&snapshot);
            show_blocked();
        }

        state.snapshot.replace(Some(snapshot));

        if !visible {
            let removed = state.item.take();

            drop(removed);
            self.leave_when_unused();
            return;
        }

        if state.item.borrow().is_none() {
            let observer = self.retain().into_super();
            let item = StatusItem::new(&state.menu, observer);

            state.item.replace(Some(item));
        }

        self.refresh_item();

        if state.menu_open.get() {
            self.refresh_menu();
        }
    }

    fn leave_when_unused(&self) {
        let state = self.ivars();

        let notifies = state
            .snapshot
            .borrow()
            .as_ref()
            .is_some_and(|snapshot| !snapshot.notifies_about.is_empty());

        if state.item.borrow().is_none() && state.settings.borrow().is_none() && !notifies {
            std::process::exit(0);
        }
    }

    fn refresh_item(&self) {
        let state = self.ivars();

        if let (Some(item), Some(snapshot)) = (&*state.item.borrow(), &*state.snapshot.borrow()) {
            let icon = Icon {
                style: snapshot.icon,
                mood: match snapshot.hub {
                    HubState::Unreachable { for_long: true, .. } => Mood::Unreachable,
                    _ if snapshot.unseen_alert => Mood::Alert,
                    _ => Mood::Well,
                },
                busy: snapshot.activity.is_some(),
            };

            item.show(self.mtm(), &icon, &wording::icon(snapshot, Utc::now()));
        }
    }

    fn refresh_menu(&self) {
        let state = self.ivars();
        let snapshot = state.snapshot.borrow();
        let Some(snapshot) = &*snapshot else {
            return;
        };
        let now = Utc::now();
        let rows = wording::rows(snapshot, now, describe_locally);
        let name_width = rows::name_width(&rows);
        let opens_dashboard = snapshot.dashboard.is_some();
        let alerts = snapshot.alerts.as_deref().unwrap_or_default();
        let same_shape = state.opens_dashboard.get() == opens_dashboard
            && *state.alerts.borrow() == alerts
            && state.rows.borrow().len() == rows.len()
            && state
                .rows
                .borrow()
                .iter()
                .zip(&rows)
                .all(|(view, row)| view.frame().size.height == rows::height(row));

        if let Some(freshness) = wording::freshness(snapshot, now) {
            self.limits_footer().show(&freshness);
        }

        if same_shape {
            for (view, row) in state.rows.borrow().iter().zip(rows) {
                view.show(row, name_width);
            }
        } else {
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
        let mut views = Vec::with_capacity(rows.len());
        let shows_limits = rows.iter().any(|row| matches!(row, Row::Limit(_)));

        menu.removeAllItems();

        for row in rows {
            let starts_group = row.starts_group();
            let view = RowView::new(mtm, row, name_width);
            let item = NSMenuItem::new(mtm);

            if !views.is_empty() && starts_group {
                menu.addItem(&NSMenuItem::separatorItem(mtm));
            }

            item.setView(Some(&view));
            menu.addItem(&item);
            views.push(view);
        }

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

    fn create_settings(&self) -> OpenSettings {
        let window = SettingsWindow::new(
            self.mtm(),
            &Actions {
                target: self.retain().into_super().into_super(),
                visible: sel!(chooseVisible:),
                icon: sel!(chooseIcon:),
                notifications: sel!(chooseNotifications:),
                allow_notifications: sel!(allowNotifications:),
            },
        );
        let measure = RcBlock::new(|_: std::ptr::NonNull<NSTimer>| {
            with_controller(|controller| {
                if let Some(open) = &*controller.ivars().settings.borrow() {
                    open.window.measure();
                    show_blocked();
                }
            });
        });
        let timer = unsafe {
            NSTimer::scheduledTimerWithTimeInterval_repeats_block(
                MEASURE_MEMORY_SECONDS,
                true,
                &measure,
            )
        };

        timer.setTolerance(MEASURE_MEMORY_SECONDS / 5.0);
        window
            .window()
            .setDelegate(Some(ProtocolObject::from_ref(self)));
        OpenSettings { window, timer }
    }
}

fn show_blocked() {
    notifications::read_blocked(|blocked| {
        DispatchQueue::main().exec_async(move || {
            with_controller(|controller| {
                if let Some(open) = &*controller.ivars().settings.borrow() {
                    open.window.show_blocked(blocked);
                }
            });
        });
    });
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
    let mut output = std::io::stdout().lock();

    if let Ok(line) = serde_json::to_string(&event) {
        let _ = writeln!(output, "{line}").and_then(|()| output.flush());
    }
}

fn follow_agent() {
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        match serde_json::from_str::<Snapshot>(&line) {
            Ok(snapshot) => DispatchQueue::main().exec_async(move || {
                autoreleasepool(|_| {
                    with_controller(|controller| controller.receive(snapshot));
                });
            }),
            Err(error) => crate::log::error("The menu bar couldn't read the agent's state", error),
        }
    }

    std::process::exit(0);
}

fn window_shortcuts(mtm: MainThreadMarker) -> Retained<NSMenu> {
    let main = NSMenu::new(mtm);
    let holder = NSMenuItem::new(mtm);
    let shortcuts = NSMenu::new(mtm);

    for (title, action, key) in [
        (ns_string!("Close"), sel!(performClose:), ns_string!("w")),
        (ns_string!("Copy"), sel!(copy:), ns_string!("c")),
    ] {
        unsafe { shortcuts.addItemWithTitle_action_keyEquivalent(title, Some(action), key) };
    }

    holder.setSubmenu(Some(&shortcuts));
    main.addItem(&holder);
    main
}

fn leave_after(delay: Duration) {
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        std::process::exit(0);
    });
}

pub fn run(agent: &str) -> ExitCode {
    if let Err(error) = connect_to_agent(agent) {
        crate::log::error("The menu bar couldn't reach the agent", error);
        return ExitCode::FAILURE;
    }

    std::thread::spawn(follow_agent);
    start(|| send(Event::Started))
}

fn connect_to_agent(agent: &str) -> std::io::Result<()> {
    let stream = std::os::unix::net::UnixStream::connect(agent)?;

    for standard in [libc::STDIN_FILENO, libc::STDOUT_FILENO] {
        if unsafe { libc::dup2(stream.as_raw_fd(), standard) } == -1 {
            return Err(std::io::Error::last_os_error());
        }
    }

    Ok(())
}

pub fn open_notification() -> ExitCode {
    LEAVES_ONCE_CLICKED.store(true, Ordering::Relaxed);
    start(|| leave_after(LONGEST_WAIT_FOR_CLICK))
}

fn start(ready: impl FnOnce()) -> ExitCode {
    let Some(mtm) = MainThreadMarker::new() else {
        return ExitCode::FAILURE;
    };
    let app = NSApplication::sharedApplication(mtm);

    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    app.setMainMenu(Some(&window_shortcuts(mtm)));
    CONTROLLER.with(|controller| controller.get_or_init(|| Controller::new(mtm)).clone());

    with_controller(|controller| {
        notifications::answer_clicks(ProtocolObject::from_ref(controller));
    });
    ready();
    app.run();
    ExitCode::SUCCESS
}
