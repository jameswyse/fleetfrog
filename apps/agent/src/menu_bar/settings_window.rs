use std::cell::Cell;
use std::collections::BTreeSet;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Sel};
use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAccessibility, NSAppearance, NSApplication, NSBackingStoreType, NSBox, NSBoxType, NSButton,
    NSColor, NSControlStateValueOff, NSControlStateValueOn, NSFont, NSFontWeightRegular,
    NSFontWeightSemibold, NSImage, NSImageView, NSLineBreakMode, NSSegmentedControl, NSSwitch,
    NSTextField, NSTitlePosition, NSView, NSWindow, NSWindowOrderingMode, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSSize, NSString, ns_string};

use super::drawing::{
    Mood, brand, colour_icon, draw_colour_frog, draw_tool_mark, image, is_dark, mono_icon, rect,
};
use super::messages::{LIMIT_TOOLS, Snapshot};
use super::settings::{IconStyle, Topic};
use crate::client::views::agent_name;
use crate::process_memory::footprint;
use crate::version::agent_build;

const WIDTH: f64 = 500.0;
const HEIGHT_WITHOUT_LIMITS: f64 = 532.0;
const LIMITS_TOP: f64 = 384.0;
const LIMITS_HEADING: f64 = 38.0;
const LIMITS_LINE: f64 = 28.0;
const BETWEEN_GROUPS: f64 = 16.0;
const EDGE: f64 = 20.0;
const PAD: f64 = 14.0;
const GAP: f64 = 8.0;
const MARK: NSSize = NSSize::new(16.0, 16.0);
const SPACE_FOR_MARK: &str = "      ";
const FROG: NSSize = NSSize::new(64.0, 49.0);

struct NotificationSwitch {
    topic: Topic,
    switch: Retained<NSSwitch>,
    allow: Retained<NSButton>,
}

impl NotificationSwitch {
    fn is_on(&self) -> bool {
        self.switch.state() == NSControlStateValueOn
    }
}

pub struct SettingsWindow {
    window: Retained<NSWindow>,
    visible: Retained<NSSwitch>,
    management: Retained<NSSwitch>,
    icon: Retained<NSSegmentedControl>,
    notifications: [NotificationSwitch; 2],
    hub: Retained<NSTextField>,
    agent_memory: Retained<NSTextField>,
    menu_bar_memory: Retained<NSTextField>,
    limits: Vec<(&'static str, Retained<NSButton>)>,
    agent_process: Cell<Option<u32>>,
}

pub struct Actions {
    pub target: Retained<AnyObject>,
    pub visible: Sel,
    pub management: Sel,
    pub icon: Sel,
    pub notifications: Sel,
    pub allow_notifications: Sel,
    pub limit: Sel,
}

struct Sheet {
    root: Retained<NSView>,
    height: f64,
    mtm: MainThreadMarker,
}

impl Sheet {
    fn label(&self, text: &str, size: f64, bold: bool, quiet: bool) -> Retained<NSTextField> {
        let label = NSTextField::labelWithString(&NSString::from_str(text), self.mtm);
        let weight = unsafe {
            if bold {
                NSFontWeightSemibold
            } else {
                NSFontWeightRegular
            }
        };

        label.setFont(Some(&NSFont::monospacedDigitSystemFontOfSize_weight(
            size, weight,
        )));

        if quiet {
            label.setTextColor(Some(&NSColor::secondaryLabelColor()));
        }

        label.sizeToFit();
        label
    }

    fn left(&self, view: &NSView, x: f64, top: f64) {
        let height = view.frame().size.height;

        view.setFrameOrigin(NSPoint::new(x, self.height - top - height));
        self.root.addSubview(view);
    }

    fn right(&self, view: &NSView, middle: f64) {
        let size = view.frame().size;

        self.left(
            view,
            WIDTH - EDGE - PAD - size.width,
            middle - size.height / 2.0,
        );
    }

    fn group(&self, top: f64, height: f64, lines: &[f64]) {
        let area = rect(EDGE, self.height - top - height, WIDTH - 2.0 * EDGE, height);
        let group = NSBox::initWithFrame(NSBox::alloc(self.mtm), area);

        group.setBoxType(NSBoxType::Custom);
        group.setTitlePosition(NSTitlePosition::NoTitle);
        group.setCornerRadius(12.0);
        group.setBorderWidth(0.0);
        group.setFillColor(&NSColor::quaternarySystemFillColor());
        self.root.addSubview(&group);

        for line in lines {
            let area = rect(
                EDGE + PAD,
                self.height - top - line,
                WIDTH - 2.0 * (EDGE + PAD),
                1.0,
            );
            let line = NSBox::initWithFrame(NSBox::alloc(self.mtm), area);

            line.setBoxType(NSBoxType::Separator);
            self.root.addSubview(&line);
        }
    }

    fn name(&self, name: &str, middle: f64) {
        let name = self.label(name, 13.0, false, false);

        self.left(&name, EDGE + PAD, middle - name.frame().size.height / 2.0);
    }

    fn notification_switch(
        &self,
        topic: Topic,
        name: &str,
        middle: f64,
        actions: &Actions,
    ) -> NotificationSwitch {
        let switch = NSSwitch::new(self.mtm);
        let allow = unsafe {
            NSButton::buttonWithTitle_target_action(
                ns_string!("Allow in System Settings…"),
                Some(&actions.target),
                Some(actions.allow_notifications),
                self.mtm,
            )
        };

        switch.sizeToFit();
        switch.setAccessibilityLabel(Some(&NSString::from_str(name)));
        allow.sizeToFit();
        allow.setHidden(true);
        self.name(name, middle);
        self.right(&switch, middle);
        self.left(
            &allow,
            switch.frame().origin.x - GAP - allow.frame().size.width,
            middle - allow.frame().size.height / 2.0,
        );

        unsafe {
            switch.setTarget(Some(&actions.target));
            switch.setAction(Some(actions.notifications));
        }

        NotificationSwitch {
            topic,
            switch,
            allow,
        }
    }

    fn value(&self, name: &str, middle: f64) -> Retained<NSTextField> {
        let value = self.label(" ", 13.0, false, true);
        let height = value.frame().size.height;

        value.setFrameSize(NSSize::new(250.0, height));
        value.setAlignment(objc2_app_kit::NSTextAlignment::Right);
        value.setLineBreakMode(NSLineBreakMode::ByTruncatingMiddle);
        value.setSelectable(true);
        value.setAccessibilityLabel(Some(&NSString::from_str(name)));
        self.name(name, middle);
        self.right(&value, middle);
        value
    }

    fn limits(
        &self,
        tools: &[&'static str],
        actions: &Actions,
    ) -> Vec<(&'static str, Retained<NSButton>)> {
        if tools.is_empty() {
            return Vec::new();
        }

        self.group(LIMITS_TOP, limits_height(tools.len()) - BETWEEN_GROUPS, &[]);
        self.left(
            &self.label("Limits in menu bar", 13.0, true, false),
            EDGE + PAD,
            LIMITS_TOP + 13.0,
        );

        tools
            .iter()
            .enumerate()
            .map(|(index, tool)| {
                let x = EDGE + PAD + (index % 2) as f64 * (WIDTH / 2.0 - EDGE - PAD);
                let middle = LIMITS_TOP + LIMITS_HEADING + LIMITS_LINE * ((index / 2) as f64 + 0.5);

                (*tool, self.limit(tool, x, middle, actions))
            })
            .collect()
    }

    fn limit(
        &self,
        tool: &'static str,
        x: f64,
        middle: f64,
        actions: &Actions,
    ) -> Retained<NSButton> {
        let name = NSString::from_str(agent_name(tool));
        let mark = NSImageView::imageViewWithImage(&mark(tool), self.mtm);
        let checkbox = unsafe {
            NSButton::checkboxWithTitle_target_action(
                &NSString::from_str(&format!("{SPACE_FOR_MARK}{name}")),
                Some(&actions.target),
                Some(actions.limit),
                self.mtm,
            )
        };

        checkbox.sizeToFit();
        checkbox.setAccessibilityLabel(Some(&name));
        checkbox.setTag(
            LIMIT_TOOLS
                .iter()
                .position(|known| *known == tool)
                .map_or(-1, |index| index as isize),
        );
        mark.setFrameSize(MARK);
        mark.setAccessibilityElement(false);
        self.left(&checkbox, x, middle - checkbox.frame().size.height / 2.0);
        self.left(&mark, x + 24.0, middle - MARK.height / 2.0);
        checkbox
    }
}

fn limits_height(count: usize) -> f64 {
    if count == 0 {
        0.0
    } else {
        LIMITS_HEADING + LIMITS_LINE * count.div_ceil(2) as f64 + PAD / 2.0 + BETWEEN_GROUPS
    }
}

fn mark(tool: &'static str) -> Retained<NSImage> {
    image(MARK, move |_| {
        let dark = is_dark(&NSAppearance::currentDrawingAppearance());

        draw_tool_mark(tool, NSPoint::ZERO, MARK.width, &brand(tool, dark));
    })
}

impl SettingsWindow {
    pub fn new(mtm: MainThreadMarker, actions: &Actions, limits: &[&'static str]) -> Self {
        let limits_height = limits_height(limits.len());
        let height = HEIGHT_WITHOUT_LIMITS + limits_height;
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                rect(0.0, 0.0, WIDTH, height),
                NSWindowStyleMask::Titled | NSWindowStyleMask::Closable,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        let sheet = Sheet {
            root: NSView::new(mtm),
            height,
            mtm,
        };

        unsafe { window.setReleasedWhenClosed(false) };
        window.setTitle(ns_string!("FleetFrog Settings"));
        window.setContentView(Some(&sheet.root));

        let frog = NSImageView::imageViewWithImage(
            &image(FROG, |area| draw_colour_frog(area, 8.5, Mood::Well)),
            mtm,
        );
        let version = sheet.label(&format!("Version {}", agent_build()), 12.0, false, true);

        frog.setFrameSize(FROG);
        frog.setAccessibilityElement(false);
        version.setSelectable(true);
        sheet.left(&frog, EDGE + 4.0, 16.0);
        sheet.left(
            &sheet.label("FleetFrog", 17.0, true, false),
            EDGE + 82.0,
            20.0,
        );
        sheet.left(&version, EDGE + 82.0, 43.0);

        sheet.group(84.0, 284.0, &[63.0, 107.0, 151.0, 196.0]);

        let visible = NSSwitch::new(mtm);
        let help = sheet.label(
            "You can turn it back on in this Mac's settings in the hub.",
            11.0,
            false,
            true,
        );

        visible.sizeToFit();
        visible.setAccessibilityLabel(Some(ns_string!("Show in menu bar")));
        visible.setAccessibilityHelp(Some(&help.stringValue()));
        sheet.name("Show in menu bar", 105.0);
        sheet.left(&help, EDGE + PAD, 115.0);
        sheet.right(&visible, 105.0);

        let notifications = [
            (Topic::Alerts, "Alert notifications", 169.5),
            (Topic::Resets, "Limit reset notifications", 213.5),
        ]
        .map(|(topic, name, middle)| sheet.notification_switch(topic, name, middle, actions));

        let icon = NSSegmentedControl::new(mtm);

        icon.setSegmentCount(2);

        for (index, name, image) in [
            (0, "Colour", colour_icon(Mood::Well)),
            (1, "Mono", mono_icon()),
        ] {
            icon.setLabel_forSegment(&NSString::from_str(name), index);
            icon.setImage_forSegment(Some(&image), index);
        }

        icon.sizeToFit();
        icon.setAccessibilityLabel(Some(ns_string!("Icon")));
        sheet.name("Icon", 257.5);
        sheet.right(&icon, 257.5);
        let management = NSSwitch::new(mtm);
        management.sizeToFit();
        management.setAccessibilityLabel(Some(ns_string!("Manage permissions from the dashboard")));
        management.setAccessibilityHelp(Some(&NSString::from_str(crate::management::WARNING)));
        sheet.name("Manage permissions from the dashboard", 301.0);
        sheet.right(&management, 301.0);
        sheet.left(
            &sheet.label(
                "Hub admins can change permissions, including ones that delete work",
                11.0,
                false,
                true,
            ),
            EDGE + PAD,
            320.0,
        );
        sheet.left(
            &sheet.label(
                "or Docker volumes. They can also see excluded and shared folders.",
                11.0,
                false,
                true,
            ),
            EDGE + PAD,
            336.0,
        );

        unsafe {
            management.setTarget(Some(&actions.target));
            management.setAction(Some(actions.management));
            visible.setTarget(Some(&actions.target));
            visible.setAction(Some(actions.visible));
            icon.setTarget(Some(&actions.target));
            icon.setAction(Some(actions.icon));
        }

        let limits = sheet.limits(limits, actions);
        let top = LIMITS_TOP + limits_height;

        sheet.group(top, 126.0, &[42.0, 84.0]);

        let hub = sheet.value("Hub", top + 21.0);
        let agent_memory = sheet.value("Agent memory", top + 63.0);
        let menu_bar_memory = sheet.value("Menu bar memory", top + 105.0);

        window.center();

        Self {
            window,
            visible,
            management,
            icon,
            notifications,
            hub,
            agent_memory,
            menu_bar_memory,
            limits,
            agent_process: Cell::new(None),
        }
    }

    pub fn window(&self) -> &NSWindow {
        &self.window
    }

    pub fn offers_all(&self, limits: &[&'static str]) -> bool {
        limits
            .iter()
            .all(|tool| self.limits.iter().any(|(offered, _)| offered == tool))
    }

    pub fn take_place_of(&self, other: &Self) {
        let frame = other.window.frame();

        self.window.setFrameTopLeftPoint(NSPoint::new(
            frame.origin.x,
            frame.origin.y + frame.size.height,
        ));
        self.window
            .orderWindow_relativeTo(NSWindowOrderingMode::Below, other.window.windowNumber());

        if other.window.isKeyWindow() {
            self.window.makeKeyWindow();
        }

        other.window.setDelegate(None);
        other.window.close();
    }

    pub fn bring_forward(&self, mtm: MainThreadMarker) {
        #[allow(
            deprecated,
            reason = "activate() can't bring a menu bar app's first window forward"
        )]
        NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
        self.window.makeKeyAndOrderFront(None);
    }

    pub fn chosen_management(&self) -> bool {
        self.management.state() == NSControlStateValueOn
    }
    pub fn chosen_visible(&self) -> bool {
        self.visible.state() == NSControlStateValueOn
    }

    pub fn chosen_icon(&self) -> IconStyle {
        if self.icon.selectedSegment() == 1 {
            IconStyle::Mono
        } else {
            IconStyle::Colour
        }
    }

    pub fn chosen_notifications(&self) -> BTreeSet<Topic> {
        let on = self.notifications.iter().filter(|row| row.is_on());

        on.map(|row| row.topic).collect()
    }

    pub fn show_blocked(&self, blocked: bool) {
        for row in &self.notifications {
            row.allow.setHidden(!(blocked && row.is_on()));
        }
    }

    pub fn show(&self, snapshot: &Snapshot) {
        self.management.setState(if snapshot.management {
            NSControlStateValueOn
        } else {
            NSControlStateValueOff
        });
        self.visible.setState(if snapshot.visible {
            NSControlStateValueOn
        } else {
            NSControlStateValueOff
        });

        for row in &self.notifications {
            row.switch
                .setState(if snapshot.notifies_about.contains(&row.topic) {
                    NSControlStateValueOn
                } else {
                    NSControlStateValueOff
                });
        }

        for (tool, checkbox) in &self.limits {
            let shown = snapshot.shown_limits.iter().any(|shown| shown == tool);

            checkbox.setState(if shown {
                NSControlStateValueOn
            } else {
                NSControlStateValueOff
            });
        }

        self.icon
            .setSelectedSegment(isize::from(snapshot.icon == IconStyle::Mono));
        self.hub
            .setStringValue(&NSString::from_str(&snapshot.hub_name));
        self.agent_process.set(Some(snapshot.agent_process));
        self.measure();
    }

    pub fn measure(&self) {
        for (field, process) in [
            (&self.agent_memory, self.agent_process.get()),
            (&self.menu_bar_memory, Some(std::process::id())),
        ] {
            let text = process
                .and_then(footprint)
                .map_or("Unknown".into(), |bytes| {
                    format!("{:.0} MB", bytes as f64 / 1_048_576.0)
                });

            field.setStringValue(&NSString::from_str(&text));
        }
    }
}
