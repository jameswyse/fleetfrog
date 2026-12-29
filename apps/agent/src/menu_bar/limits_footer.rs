use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2::runtime::{NSObject, Sel};
use objc2_app_kit::{NSBezelStyle, NSButton, NSColor, NSControlSize, NSTextField, NSView};
use objc2_foundation::{NSPoint, NSString};

use super::drawing::rect;
use super::rows::{INSET, WIDTH, regular, width_of};
use super::wording::Freshness;

const HEIGHT: f64 = 28.0;

pub struct LimitsFooter {
    view: Retained<NSView>,
    updated: Retained<NSTextField>,
    refresh: Retained<NSButton>,
}

impl LimitsFooter {
    pub fn new(mtm: MainThreadMarker, target: &NSObject, action: Sel) -> Self {
        let view = NSView::new(mtm);
        let updated = NSTextField::labelWithString(&NSString::new(), mtm);
        let refresh = unsafe {
            NSButton::buttonWithTitle_target_action(
                &NSString::new(),
                Some(target),
                Some(action),
                mtm,
            )
        };

        view.setFrame(rect(0.0, 0.0, WIDTH, HEIGHT));
        updated.setFont(Some(&regular(11.0)));
        updated.setTextColor(Some(&NSColor::secondaryLabelColor()));
        refresh.setControlSize(NSControlSize::Small);
        refresh.setFont(Some(&regular(11.0)));
        refresh.setBezelStyle(NSBezelStyle::AccessoryBar);
        refresh.setShowsBorderOnlyWhileMouseInside(true);
        view.addSubview(&updated);
        view.addSubview(&refresh);

        Self {
            view,
            updated,
            refresh,
        }
    }

    pub fn view(&self) -> &NSView {
        &self.view
    }

    pub fn show(&self, freshness: &Freshness) {
        let title = if freshness.refreshing {
            "Refreshing…"
        } else {
            "Refresh"
        };

        self.updated
            .setStringValue(&NSString::from_str(&freshness.updated));
        self.refresh.setTitle(&NSString::from_str(title));
        self.refresh.setEnabled(freshness.can_refresh);
        self.updated.sizeToFit();
        self.refresh.sizeToFit();

        let middle = |height: f64| (HEIGHT - height) / 2.0;
        let label = self.updated.frame().size;
        let button = self.refresh.frame().size;
        let padding = (button.width - width_of(title, &regular(11.0))) / 2.0;

        self.updated
            .setFrameOrigin(NSPoint::new(INSET - 2.0, middle(label.height)));
        self.refresh.setFrameOrigin(NSPoint::new(
            WIDTH - INSET - button.width + padding,
            middle(button.height),
        ));
    }
}
