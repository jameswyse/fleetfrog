use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::runtime::NSObjectProtocol;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSAccessibility, NSAccessibilityStaticTextRole, NSAppearanceCustomization,
    NSAutoresizingMaskOptions, NSColor, NSCompositingOperation, NSFont, NSFontWeight,
    NSFontWeightRegular, NSFontWeightSemibold, NSMenu, NSMenuItem, NSRectFillUsingOperation,
    NSView,
};
use objc2_foundation::{NSPoint, NSRect, NSString};

use super::drawing::{
    Mood, Text, brand, draw_bar, draw_colour_frog, draw_tool_mark, hex, is_dark, rect,
};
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
            let dark = is_dark(&self.effectiveAppearance());

            let Shown { row, name_width } = &*self.ivars().borrow();

            match row {
                Row::Status { detail, unreachable } => draw_status(detail, *unreachable, width),
                Row::Machine(machine) => draw_machine(machine, width),
                Row::LimitHeadings => draw_limit_headings(&Columns::new(*name_width, width)),
                Row::Limit(limit) => {
                    draw_limit(limit, &Columns::new(*name_width, width), dark);
                }
                Row::Account { tool, name, detail } => draw_account(tool, name, detail, width, dark),
                Row::LimitDetail(limit) => draw_limit_detail(limit, width, dark),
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
}

pub fn show_in_place(views: &[Retained<RowView>], rows: &[Row], name_width: f64) -> bool {
    let same_shape = views.len() == rows.len()
        && views
            .iter()
            .zip(rows)
            .all(|(view, row)| view.frame().size.height == height(row));

    if same_shape {
        for (view, row) in views.iter().zip(rows) {
            view.show(row.clone(), name_width);
        }
    }

    same_shape
}

pub fn add_to_menu(
    mtm: MainThreadMarker,
    menu: &NSMenu,
    rows: Vec<Row>,
    name_width: f64,
) -> Vec<Retained<RowView>> {
    rows.into_iter()
        .map(|row| {
            let starts_group = row.starts_group();
            let view = RowView::new(mtm, row, name_width);
            let item = NSMenuItem::new(mtm);

            if menu.numberOfItems() > 0 && starts_group {
                menu.addItem(&NSMenuItem::separatorItem(mtm));
            }

            item.setView(Some(&view));
            menu.addItem(&item);
            view
        })
        .collect()
}

pub fn height(row: &Row) -> f64 {
    match row {
        Row::Status { .. } => 40.0,
        Row::Machine(_) => 54.0,
        Row::LimitHeadings => 20.0,
        Row::Limit(_) => LINE,
        Row::Account { .. } => 40.0,
        Row::LimitDetail(_) => 56.0,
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

pub fn semibold(size: f64) -> Retained<NSFont> {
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

fn draw_account(tool: &str, name: &str, detail: &str, width: f64, dark: bool) {
    let x = INSET + 40.0;
    let widest = width - INSET - x;

    draw_tool_mark(
        tool,
        NSPoint::new(INSET + 2.0, 8.0),
        24.0,
        &brand(tool, dark),
    );
    Text::new(name, &semibold(13.0), &NSColor::labelColor()).draw_left(x, 4.0, widest);
    Text::new(detail, &regular(11.0), &NSColor::secondaryLabelColor()).draw_left(x, 21.0, widest);
}

fn draw_limit_detail(limit: &LimitRow, width: f64, dark: bool) {
    let quiet = NSColor::secondaryLabelColor();
    let Inks { name, fill, figure } = inks(limit, dark);
    let end = width - INSET;
    let resets = Text::new(&limit.resets, &regular(11.0), &quiet);
    let resets_start = end - resets.width().ceil();

    if let Some(reading) = &limit.reading {
        let percentage = if reading.left.is_some() {
            format!("{} left", reading.percentage)
        } else {
            reading.percentage.clone()
        };
        let start = Text::new(&percentage, &semibold(13.0), &figure).draw_right(end, 4.0);

        Text::new(&limit.name, &semibold(13.0), &name).draw_left(INSET, 4.0, start - GAP - INSET);
        draw_reading(reading, INSET, end - INSET, 26.0, &fill);
    }

    Text::new(&limit.pace, &regular(11.0), &quiet).draw_left(
        INSET,
        37.0,
        resets_start - GAP - INSET,
    );
    resets.draw_right(end, 37.0);
}

struct Inks {
    name: Retained<NSColor>,
    fill: Retained<NSColor>,
    figure: Retained<NSColor>,
}

fn inks(limit: &LimitRow, dark: bool) -> Inks {
    let (name, fill) = if limit.muted {
        (
            NSColor::secondaryLabelColor(),
            NSColor::tertiaryLabelColor(),
        )
    } else {
        (NSColor::labelColor(), brand(&limit.tool, dark))
    };

    Inks {
        figure: match (limit.tone, dark) {
            (Tone::Plain, _) => name.clone(),
            (Tone::Ahead, false) => hex(0x9a5b06),
            (Tone::Ahead, true) => hex(0xe8b04f),
            (Tone::Danger, false) => hex(0xb3261e),
            (Tone::Danger, true) => hex(0xf0857c),
        },
        name,
        fill,
    }
}

fn draw_limit(limit: &LimitRow, columns: &Columns, dark: bool) {
    let Inks { name, fill, figure } = inks(limit, dark);

    if limit.is_provider {
        draw_tool_mark(
            &limit.tool,
            NSPoint::new(INSET, 5.5),
            15.0,
            &brand(&limit.tool, dark),
        );
    }

    Text::new(&limit.name, &name_font(limit), &name).draw_left(NAME, 5.0, columns.name_width);

    if let Some(reading) = &limit.reading {
        let quiet = NSColor::secondaryLabelColor();

        draw_reading(
            reading,
            columns.bar,
            columns.bar_width,
            (LINE - BAR) / 2.0,
            &fill,
        );
        Text::new(&reading.percentage, &semibold(13.0), &figure).draw_right(columns.left_end, 5.0);
        Text::new(&reading.reset, &regular(11.0), &quiet).draw_right(columns.reset_end, 6.5);
    }
}

fn draw_reading(reading: &Reading, bar: f64, bar_width: f64, top: f64, fill: &NSColor) {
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
