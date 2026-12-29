use std::cell::RefCell;

use objc2::rc::Retained;
use objc2::runtime::{NSObject, ProtocolObject, Sel};
use objc2::{MainThreadMarker, Message};
use objc2_app_kit::{
    NSAccessibility, NSAppearance, NSBezierPath, NSColor, NSCompositingOperation,
    NSGraphicsContext, NSImage, NSLineCapStyle, NSMenu, NSMenuDelegate, NSMenuItem,
};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};

use super::drawing::{Text, brand, draw_bar, draw_tool_mark, image, is_dark, rect};
use super::limits_footer::LimitsFooter;
use super::local_time::describe_locally;
use super::messages::Snapshot;
use super::rows::{self, RowView, semibold, width_of};
use super::settings::IconStyle;
use super::status_item::StatusItem;
use super::wording::{self, Figure, FigureStyle};
use crate::time::Utc;

const HEIGHT: f64 = 20.0;
const MARK: f64 = 15.0;
const TEXT: f64 = MARK + 5.0;
const TEXT_SIZE: f64 = 12.5;

pub struct LimitsItem {
    pub tool: String,
    item: StatusItem,
    menu: Retained<NSMenu>,
    rows: RefCell<Vec<Retained<RowView>>>,
    footer: LimitsFooter,
}

pub fn autosave_name(tool: &str) -> String {
    crate::instance::named(&format!("fleetfrog-limits-{tool}"))
}

impl LimitsItem {
    pub fn new(
        mtm: MainThreadMarker,
        tool: &str,
        delegate: &ProtocolObject<dyn NSMenuDelegate>,
        target: &NSObject,
        refresh: Sel,
    ) -> Self {
        let menu = NSMenu::new(mtm);

        menu.setAutoenablesItems(false);
        menu.setMinimumWidth(rows::WIDTH);
        menu.setDelegate(Some(delegate));

        Self {
            tool: tool.into(),
            item: StatusItem::new(&autosave_name(tool), width(), &menu, target.retain()),
            menu,
            rows: RefCell::default(),
            footer: LimitsFooter::new(mtm, target, refresh),
        }
    }

    pub fn is_visible(&self) -> bool {
        self.item.is_visible()
    }

    pub fn opens(&self, menu: &NSMenu) -> bool {
        std::ptr::eq(&*self.menu, menu)
    }

    pub fn show(&self, mtm: MainThreadMarker, snapshot: &Snapshot) {
        let figure = wording::figure(snapshot, &self.tool, Utc::now(), describe_locally);
        let label = NSString::from_str(&figure.spoken);
        let tooltip = NSString::from_str(&figure.tooltip);

        if let Some(button) = self
            .item
            .show(mtm, &figure_image(&self.tool, figure, snapshot.icon))
        {
            button.setAccessibilityLabel(Some(&label));
            button.setToolTip(Some(&tooltip));
        }
    }

    pub fn show_menu(&self, mtm: MainThreadMarker, snapshot: &Snapshot) {
        let now = Utc::now();
        let rows = wording::limits_rows(snapshot, &self.tool, now, describe_locally);
        let freshness = wording::freshness(snapshot, Some(&self.tool), now);

        if let Some(freshness) = &freshness {
            self.footer.show(freshness);
        }

        if rows::show_in_place(&self.rows.borrow(), &rows, 0.0) {
            return;
        }

        self.menu.removeAllItems();
        self.rows
            .replace(rows::add_to_menu(mtm, &self.menu, rows, 0.0));

        if freshness.is_some() {
            let item = NSMenuItem::new(mtm);

            item.setView(Some(self.footer.view()));
            self.menu.addItem(&item);
        }
    }
}

fn width() -> f64 {
    TEXT + width_of("100%", &semibold(TEXT_SIZE))
}

fn figure_image(tool: &str, figure: Figure, icon: IconStyle) -> Retained<NSImage> {
    let tool = tool.to_string();
    let mono = icon == IconStyle::Mono;
    let picture = image(NSSize::new(width(), HEIGHT), move |_| {
        let dark = is_dark(&NSAppearance::currentDrawingAppearance());
        let (mark, ink) = if mono {
            (NSColor::blackColor(), NSColor::blackColor())
        } else {
            (brand(&tool, dark), NSColor::labelColor())
        };

        draw_tool_mark(&tool, NSPoint::new(0.0, (HEIGHT - MARK) / 2.0), MARK, &mark);
        draw_figure(&figure, &ink);
    });

    picture.setTemplate(mono);
    picture
}

fn draw_figure(figure: &Figure, ink: &NSColor) {
    let text = |ink: &NSColor| Text::new(&figure.text, &semibold(TEXT_SIZE), ink);
    let width = text(ink).width();
    let draw = |ink: &NSColor| text(ink).draw_left(TEXT, 2.0, f64::INFINITY);

    match figure.style {
        FigureStyle::Plain => {
            draw(ink);
        }
        FigureStyle::Near => {
            draw(ink);
            draw_bar(rect(TEXT, 17.5, width, 1.5), ink);
        }
        FigureStyle::Reached => {
            draw_box(rect(TEXT - 3.0, 2.0, width + 6.0, 16.0), ink);

            if let Some(context) = NSGraphicsContext::currentContext() {
                context.setCompositingOperation(NSCompositingOperation::DestinationOut);
                draw(&NSColor::blackColor());
                context.setCompositingOperation(NSCompositingOperation::SourceOver);
            }
        }
        FigureStyle::Old => {
            draw(ink);
            draw_dots(TEXT, 18.0, width, ink);
        }
    }
}

fn draw_box(area: NSRect, ink: &NSColor) {
    ink.set();
    NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(area, 4.0, 4.0).fill();
}

fn draw_dots(x: f64, y: f64, width: f64, ink: &NSColor) {
    let line = NSBezierPath::bezierPath();
    let dashes = [0.0, 3.0];

    ink.set();
    line.moveToPoint(NSPoint::new(x + 1.0, y));
    line.lineToPoint(NSPoint::new(x + width - 1.0, y));
    line.setLineWidth(1.5);
    line.setLineCapStyle(NSLineCapStyle::Round);
    unsafe { line.setLineDash_count_phase(dashes.as_ptr(), dashes.len() as isize, 0.0) };
    line.stroke();
}
