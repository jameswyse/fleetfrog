use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::runtime::NSObjectProtocol;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSAccessibility, NSAccessibilityStaticTextRole, NSAppearanceCustomization,
    NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSAutoresizingMaskOptions, NSColor,
    NSCompositingOperation, NSFont, NSFontWeight, NSFontWeightRegular, NSFontWeightSemibold,
    NSRectFillUsingOperation, NSView,
};
use objc2_foundation::{NSArray, NSPoint, NSRect, NSString};

use super::drawing::{Mood, Text, brand, draw_bar, draw_colour_frog, draw_tool_mark, hex, rect};
use super::messages::Machine;
use super::wording::{LimitRow, Reading, Row, Tone, describe_share, readings};

pub const WIDTH: f64 = 340.0;
pub const INSET: f64 = 16.0;
const GAP: f64 = 10.0;
const NAME: f64 = INSET + 22.0;
const WIDEST_NAME: f64 = 110.0;
const LINE: f64 = 26.0;
const BAR: f64 = 6.0;

#[derive(PartialEq)]
pub struct Shown {
    row: Row,
    name_width: f64,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = RefCell<Shown>]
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

            let Shown { row, name_width } = &*self.ivars().borrow();

            match row {
                Row::Status { detail, unreachable } => draw_status(detail, *unreachable, width),
                Row::Machine(machine) => draw_machine(machine, width),
                Row::LimitHeadings => draw_limit_headings(&Columns::new(*name_width, width)),
                Row::Limit(limit) => {
                    draw_limit(limit, &Columns::new(*name_width, width), self.is_dark());
                }
            }
        }
    }
);

impl RowView {
    pub fn new(mtm: MainThreadMarker, row: Row, name_width: f64) -> Retained<Self> {
        let frame = rect(0.0, 0.0, WIDTH, height(&row));
        let this = Self::alloc(mtm).set_ivars(RefCell::new(Shown { row, name_width }));
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };

        view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable);
        view.setAccessibilityElement(true);
        view.setAccessibilityRole(Some(unsafe { NSAccessibilityStaticTextRole }));
        view.describe();
        view
    }

    pub fn show(&self, row: Row, name_width: f64) {
        let shown = Shown { row, name_width };

        if *self.ivars().borrow() != shown {
            self.ivars().replace(shown);
            self.describe();
            self.setNeedsDisplay(true);
        }
    }

    fn describe(&self) {
        let row = &self.ivars().borrow().row;

        self.setAccessibilityLabel(Some(&NSString::from_str(&row.spoken())));

        if let Row::Limit(limit) = row {
            self.setToolTip(Some(&NSString::from_str(&limit.tooltip)));
        }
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
        Row::LimitHeadings => 20.0,
        Row::Limit(_) => LINE,
    }
}

pub fn name_width(rows: &[Row]) -> f64 {
    rows.iter()
        .filter_map(|row| match row {
            Row::Limit(limit) => Some(limit),
            _ => None,
        })
        .map(|limit| width_of(&limit.name, &name_font(limit)))
        .fold(0.0, f64::max)
        .min(WIDEST_NAME)
}

struct Columns {
    name_width: f64,
    bar: f64,
    bar_width: f64,
    left_end: f64,
    reset_end: f64,
}

impl Columns {
    fn new(name_width: f64, width: f64) -> Self {
        let small = regular(11.0);
        let widest = |texts: &[&str]| {
            texts
                .iter()
                .map(|text| width_of(text, &small))
                .fold(0.0, f64::max)
        };
        let reset_end = width - INSET;
        let left_end = reset_end - widest(&["Resets in", "23 hours", "30 days", "59 min"]) - GAP;
        let bar = NAME + name_width + GAP;

        Self {
            name_width,
            bar,
            bar_width: left_end - width_of("100%", &semibold(13.0)) - GAP - bar,
            left_end,
            reset_end,
        }
    }
}

fn font(size: f64, weight: NSFontWeight) -> Retained<NSFont> {
    NSFont::monospacedDigitSystemFontOfSize_weight(size, weight)
}

pub fn regular(size: f64) -> Retained<NSFont> {
    font(size, unsafe { NSFontWeightRegular })
}

fn semibold(size: f64) -> Retained<NSFont> {
    font(size, unsafe { NSFontWeightSemibold })
}

pub fn width_of(text: &str, font: &NSFont) -> f64 {
    Text::new(text, font, &NSColor::labelColor()).width().ceil()
}

fn name_font(limit: &LimitRow) -> Retained<NSFont> {
    if limit.is_provider {
        semibold(13.0)
    } else {
        regular(13.0)
    }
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

fn draw_limit_headings(columns: &Columns) {
    let quiet = NSColor::secondaryLabelColor();

    Text::new("Left", &regular(11.0), &quiet).draw_right(columns.left_end, 4.0);
    Text::new("Resets in", &regular(11.0), &quiet).draw_right(columns.reset_end, 4.0);
}

fn draw_limit(limit: &LimitRow, columns: &Columns, dark: bool) {
    let quiet = NSColor::secondaryLabelColor();
    let brand = brand(&limit.tool, dark);
    let (ink, fill) = if limit.muted {
        (quiet.clone(), NSColor::tertiaryLabelColor())
    } else {
        (NSColor::labelColor(), brand.clone())
    };

    if limit.is_provider {
        draw_tool_mark(&limit.tool, NSPoint::new(INSET, 5.5), 15.0, &brand);
    }

    Text::new(&limit.name, &name_font(limit), &ink).draw_left(NAME, 5.0, columns.name_width);

    if let Some(reading) = &limit.reading {
        let left = match (limit.tone, dark) {
            (Tone::Plain, _) => ink,
            (Tone::Ahead, false) => hex(0x9a5b06),
            (Tone::Ahead, true) => hex(0xe8b04f),
            (Tone::Danger, false) => hex(0xb3261e),
            (Tone::Danger, true) => hex(0xf0857c),
        };

        draw_reading(reading, columns, &fill);
        Text::new(&reading.percentage, &semibold(13.0), &left).draw_right(columns.left_end, 5.0);
        Text::new(&reading.reset, &regular(11.0), &quiet).draw_right(columns.reset_end, 6.5);
    }
}

fn draw_reading(reading: &Reading, columns: &Columns, fill: &NSColor) {
    let Columns { bar, bar_width, .. } = *columns;
    let top = (LINE - BAR) / 2.0;

    draw_bar(
        rect(bar, top, bar_width, BAR),
        &NSColor::quaternaryLabelColor(),
    );

    if let Some(left) = reading.left.filter(|left| *left > 0.0) {
        draw_bar(
            rect(bar, top, (bar_width * left / 100.0).max(BAR), BAR),
            fill,
        );
    }

    if let Some(time_left) = reading.time_left {
        let x = bar + bar_width * time_left;

        NSRectFillUsingOperation(rect(x - 3.0, top, 6.0, BAR), NSCompositingOperation::Clear);
        draw_bar(
            rect(x - 1.0, top - 2.0, 2.0, BAR + 4.0),
            &NSColor::labelColor(),
        );
    }
}
