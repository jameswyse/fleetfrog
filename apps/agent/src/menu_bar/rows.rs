use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::runtime::NSObjectProtocol;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSAccessibility, NSAccessibilityStaticTextRole, NSAppearanceCustomization,
    NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSAutoresizingMaskOptions, NSColor,
    NSCompositingOperation, NSFont, NSFontWeight, NSFontWeightMedium, NSFontWeightRegular,
    NSFontWeightSemibold, NSRectFillUsingOperation, NSView,
};
use objc2_foundation::{NSArray, NSPoint, NSRect, NSString};

use super::drawing::{Mood, Text, brand, draw_bar, draw_colour_frog, draw_tool_mark, hex, rect};
use super::messages::Machine;
use super::wording::{LimitRow, Row, Tone, describe_share, readings};

pub const WIDTH: f64 = 320.0;
const INSET: f64 = 16.0;
const ACCOUNT_HEADER: f64 = 28.0;
const LIMIT: f64 = 52.0;
const GAP: f64 = 8.0;

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = RefCell<Row>]
    pub struct RowView;

    unsafe impl NSObjectProtocol for RowView {}

    impl RowView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(allowsVibrancy))]
        fn allows_vibrancy(&self) -> bool {
            false
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _: NSRect) {
            let width = self.bounds().size.width;

            match &*self.ivars().borrow() {
                Row::Status { detail, unreachable } => draw_status(detail, *unreachable, width),
                Row::Machine(machine) => draw_machine(machine, width),
                Row::Account { tool, name, plan, limits } => {
                    draw_account(tool, name, plan.as_deref(), limits, self.is_dark(), width);
                }
            }
        }
    }
);

impl RowView {
    pub fn new(mtm: MainThreadMarker, row: Row) -> Retained<Self> {
        let frame = rect(0.0, 0.0, WIDTH, height(&row));
        let this = Self::alloc(mtm).set_ivars(RefCell::new(row));
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };

        view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable);
        view.setAccessibilityElement(true);
        view.setAccessibilityRole(Some(unsafe { NSAccessibilityStaticTextRole }));
        view.describe();
        view
    }

    pub fn show(&self, row: Row) {
        if *self.ivars().borrow() != row {
            self.ivars().replace(row);
            self.describe();
            self.setNeedsDisplay(true);
        }
    }

    fn describe(&self) {
        let spoken = NSString::from_str(&self.ivars().borrow().spoken());

        self.setAccessibilityLabel(Some(&spoken));
    }

    fn is_dark(&self) -> bool {
        let (light, dark) = unsafe { (NSAppearanceNameAqua, NSAppearanceNameDarkAqua) };

        self.effectiveAppearance()
            .bestMatchFromAppearancesWithNames(&NSArray::from_slice(&[light, dark]))
            .is_some_and(|name| &*name == dark)
    }
}

pub fn height(row: &Row) -> f64 {
    match row {
        Row::Status { .. } => 40.0,
        Row::Machine(_) => 54.0,
        Row::Account { limits, .. } => ACCOUNT_HEADER + LIMIT * limits.len() as f64,
    }
}

fn font(size: f64, weight: NSFontWeight) -> Retained<NSFont> {
    NSFont::monospacedDigitSystemFontOfSize_weight(size, weight)
}

fn regular(size: f64) -> Retained<NSFont> {
    font(size, unsafe { NSFontWeightRegular })
}

fn semibold(size: f64) -> Retained<NSFont> {
    font(size, unsafe { NSFontWeightSemibold })
}

fn draw_status(detail: &str, unreachable: bool, width: f64) {
    let mood = if unreachable {
        Mood::Unreachable
    } else {
        Mood::Well
    };
    let x = INSET + 40.0;
    let widest = width - INSET - x;

    draw_colour_frog(rect(INSET, 9.0, 29.0, 22.0), 8.5, mood);
    Text::new("FleetFrog", &semibold(13.0), &NSColor::labelColor()).draw_left(x, 4.0, widest);
    Text::new(detail, &regular(11.0), &NSColor::secondaryLabelColor()).draw_left(x, 21.0, widest);
}

fn draw_machine(machine: &Machine, width: f64) {
    let gap = 14.0;
    let column = (width - 2.0 * INSET - 2.0 * gap) / 3.0;

    Text::new(&machine.name, &semibold(13.0), &NSColor::labelColor()).draw_left(
        INSET,
        4.0,
        width - 2.0 * INSET,
    );

    for (index, (name, share)) in readings(machine).into_iter().enumerate() {
        let x = INSET + index as f64 * (column + gap);
        let filled = column * share.unwrap_or(0.0).clamp(0.0, 1.0);

        Text::new(name, &regular(11.0), &NSColor::secondaryLabelColor()).draw_left(x, 25.0, column);
        Text::new(
            &describe_share(share),
            &semibold(11.0),
            &NSColor::labelColor(),
        )
        .draw_right(x + column, 25.0);
        draw_bar(rect(x, 42.0, column, 4.0), &NSColor::quaternaryLabelColor());
        draw_bar(rect(x, 42.0, filled, 4.0), &NSColor::secondaryLabelColor());
    }
}

fn draw_account(
    tool: &str,
    name: &str,
    plan: Option<&str>,
    limits: &[LimitRow],
    dark: bool,
    width: f64,
) {
    let color = brand(tool, dark);
    let right = width - INSET;

    draw_tool_mark(tool, NSPoint::new(INSET, 6.0), 15.0, &color);

    let x = INSET + 22.0;
    let end = Text::new(name, &semibold(13.0), &NSColor::labelColor()).draw_left(x, 5.0, right - x);

    if let Some(plan) = plan {
        Text::new(plan, &regular(11.0), &NSColor::secondaryLabelColor()).draw_left(
            end + 6.0,
            7.0,
            right - end - 6.0,
        );
    }

    for (index, limit) in limits.iter().enumerate() {
        let top = ACCOUNT_HEADER + LIMIT * index as f64;

        draw_limit(limit, &color, dark, top, right);
    }
}

fn draw_limit(limit: &LimitRow, brand: &NSColor, dark: bool, top: f64, right: f64) {
    let danger = hex(if dark { 0xf0857c } else { 0xb3261e });
    let ahead = hex(if dark { 0xe8b04f } else { 0x9a5b06 });
    let quiet = NSColor::secondaryLabelColor();
    let ink = if limit.muted {
        quiet.clone()
    } else {
        NSColor::labelColor()
    };
    let track = right - INSET;
    let mut name_end = right;

    draw_bar(
        rect(INSET, top + 19.0, track, 6.0),
        &NSColor::quaternaryLabelColor(),
    );

    if let Some(left) = &limit.left {
        let color = if left.near { &danger } else { &ink };
        let muted = NSColor::tertiaryLabelColor();
        let fill = if limit.muted { &muted } else { brand };

        name_end = Text::new(&left.text, &semibold(13.0), color).draw_right(right, top) - GAP;

        if left.percent > 0.0 {
            draw_bar(
                rect(
                    INSET,
                    top + 19.0,
                    (track * left.percent / 100.0).max(6.0),
                    6.0,
                ),
                fill,
            );
        }
    }

    Text::new(&limit.name, &regular(13.0), &ink).draw_left(INSET, top, name_end - INSET);

    if let Some(time_left) = limit.time_left {
        let x = INSET + track * time_left;

        NSRectFillUsingOperation(
            rect(x - 3.0, top + 19.0, 6.0, 6.0),
            NSCompositingOperation::Clear,
        );
        draw_bar(rect(x - 1.0, top + 17.0, 2.0, 10.0), &NSColor::labelColor());
    }

    let mut pace_end = right;

    if let Some(reset) = &limit.reset {
        pace_end = Text::new(reset, &regular(11.0), &quiet).draw_right(right, top + 28.0) - GAP;
    }

    if let Some((text, tone)) = &limit.pace {
        let medium = font(11.0, unsafe { NSFontWeightMedium });
        let (color, font) = match tone {
            Tone::Plain => (&quiet, regular(11.0)),
            Tone::Ahead => (&ahead, medium),
            Tone::Danger => (&danger, medium),
        };

        Text::new(text, &font, color).draw_left(INSET, top + 28.0, pace_end - INSET);
    }
}
