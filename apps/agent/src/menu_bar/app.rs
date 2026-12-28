use std::cell::{Cell, OnceCell, RefCell};
use std::io::{BufRead, Write};
use std::process::ExitCode;

use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::rc::{Retained, autoreleasepool};
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, Message, define_class, msg_send, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSMenu, NSMenuDelegate, NSMenuItem,
    NSWindowDelegate, NSWorkspace, NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification,
};
use objc2_foundation::{
    NSDictionary, NSNotification, NSObject, NSString, NSTimer, NSURL, ns_string,
};

use super::local_time::MacClock;
use super::messages::{Event, HubState, Snapshot};
use super::rows::{self, RowView};
use super::settings_window::{Actions, SettingsWindow};
use super::status_item::{Icon, StatusItem};
use super::wording::{self, Row};
use crate::time::Utc;

const MEASURE_MEMORY_SECONDS: f64 = 5.0;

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
    opens_dashboard: Cell<bool>,
    menu_open: Cell<bool>,
    snapshot: RefCell<Option<Snapshot>>,
    item: RefCell<Option<StatusItem>>,
    settings: RefCell<Option<OpenSettings>>,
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

    impl Controller {
        #[unsafe(method(openDashboard:))]
        fn open_dashboard(&self, _: Option<&AnyObject>) {
            let address = self
                .ivars()
                .snapshot
                .borrow()
                .as_ref()
                .and_then(|snapshot| snapshot.dashboard.clone());

            if let Some(url) =
                address.and_then(|address| NSURL::URLWithString(&NSString::from_str(&address)))
            {
                NSWorkspace::sharedWorkspace().openURL(&url);
            }
        }

        #[unsafe(method(openSettings:))]
        fn open_settings(&self, _: Option<&AnyObject>) {
            let mtm = self.mtm();
            let mut settings = self.ivars().settings.borrow_mut();
            let open = settings.get_or_insert_with(|| self.create_settings());

            if let Some(snapshot) = &*self.ivars().snapshot.borrow() {
                open.window.show(snapshot);
            }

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
            opens_dashboard: Cell::new(false),
            menu_open: Cell::new(false),
            snapshot: RefCell::default(),
            item: RefCell::default(),
            settings: RefCell::default(),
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

        if let Some(open) = &*state.settings.borrow() {
            open.window.show(&snapshot);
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

        if state.item.borrow().is_none() && state.settings.borrow().is_none() {
            std::process::exit(0);
        }
    }

    fn refresh_item(&self) {
        let state = self.ivars();

        if let (Some(item), Some(snapshot)) = (&*state.item.borrow(), &*state.snapshot.borrow()) {
            let icon = Icon {
                style: snapshot.icon,
                unreachable: matches!(snapshot.hub, HubState::Unreachable { for_long: true, .. }),
                busy: snapshot.activity.is_some(),
            };

            item.show(self.mtm(), &icon, &wording::status(snapshot, Utc::now()));
        }
    }

    fn refresh_menu(&self) {
        let state = self.ivars();
        let snapshot = state.snapshot.borrow();
        let Some(snapshot) = &*snapshot else {
            return;
        };
        let rows = wording::rows(snapshot, Utc::now(), &MacClock::new());
        let opens_dashboard = snapshot.dashboard.is_some();
        let same_shape = state.opens_dashboard.get() == opens_dashboard
            && state.rows.borrow().len() == rows.len()
            && state
                .rows
                .borrow()
                .iter()
                .zip(&rows)
                .all(|(view, row)| view.frame().size.height == rows::height(row));

        if same_shape {
            for (view, row) in state.rows.borrow().iter().zip(rows) {
                view.show(row);
            }
        } else {
            self.fill_menu(rows, opens_dashboard);
        }
    }

    fn fill_menu(&self, rows: Vec<Row>, opens_dashboard: bool) {
        let state = self.ivars();
        let mtm = self.mtm();
        let menu = &state.menu;
        let mut views = Vec::with_capacity(rows.len());

        menu.removeAllItems();

        for row in rows {
            let follows_account = matches!(row, Row::Account { .. }) && views.len() > 2;
            let view = RowView::new(mtm, row);
            let item = NSMenuItem::new(mtm);

            if !views.is_empty() && !follows_account {
                menu.addItem(&NSMenuItem::separatorItem(mtm));
            }

            item.setView(Some(&view));
            menu.addItem(&item);
            views.push(view);
        }

        menu.addItem(&NSMenuItem::separatorItem(mtm));

        if opens_dashboard {
            menu.addItem(&self.command("Open FleetFrog", sel!(openDashboard:), ""));
        }

        menu.addItem(&self.command("Settings…", sel!(openSettings:), ","));
        state.rows.replace(views);
        state.opens_dashboard.set(opens_dashboard);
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
            },
        );
        let measure = RcBlock::new(|_: std::ptr::NonNull<NSTimer>| {
            with_controller(|controller| {
                if let Some(open) = &*controller.ivars().settings.borrow() {
                    open.window.measure();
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

pub fn run() -> ExitCode {
    let Some(mtm) = MainThreadMarker::new() else {
        return ExitCode::FAILURE;
    };
    let app = NSApplication::sharedApplication(mtm);

    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    app.setMainMenu(Some(&window_shortcuts(mtm)));
    CONTROLLER.with(|controller| controller.get_or_init(|| Controller::new(mtm)).clone());
    std::thread::spawn(follow_agent);
    app.run();
    ExitCode::SUCCESS
}
