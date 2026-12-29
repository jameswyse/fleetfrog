use std::cell::RefCell;
use std::ptr::NonNull;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{MainThreadMarker, class, msg_send};
use objc2_app_kit::{
    NSAccessibility, NSImage, NSMenu, NSStatusBar, NSStatusItem, NSStatusItemBehavior, NSView,
    NSWorkspace,
};
use objc2_foundation::{
    NSArray, NSNumber, NSObject, NSObjectNSKeyValueObserverRegistration, NSRunLoop,
    NSRunLoopCommonModes, NSString, NSTimer, NSUserDefaults, ns_string,
};

use super::drawing::{ICON_SIZE, Mood, colour_icon, mono_icon};
use super::settings::IconStyle;

const SECONDS_BETWEEN_HOPS: f64 = 2.0;
const HOP_SECONDS: f64 = 0.38;
const HOP_TIMES: [f64; 7] = [0.0, 0.16, 0.32, 0.47, 0.63, 0.79, 1.0];
const HOP_HEIGHTS: [f64; 7] = [0.0, 0.0, 1.2, 2.0, 1.2, 0.0, 0.0];
const HOP_SQUASHES: [f64; 7] = [1.0, 0.88, 1.0, 1.0, 1.0, 0.88, 1.0];
const FROG_FLOOR: f64 = 1.5;

pub struct StatusItem {
    item: Retained<NSStatusItem>,
    observer: Retained<NSObject>,
    hops: RefCell<Option<Retained<NSTimer>>>,
}

impl StatusItem {
    pub fn new(menu: &NSMenu, observer: Retained<NSObject>) -> Self {
        let name = crate::instance::named("fleetfrog");

        keep_position_from_before_the_app(&name);

        let item = NSStatusBar::systemStatusBar().statusItemWithLength(ICON_SIZE.width + 6.0);

        item.setAutosaveName(Some(&NSString::from_str(&name)));
        item.setBehavior(NSStatusItemBehavior::RemovalAllowed);
        item.setMenu(Some(menu));
        item.setVisible(true);

        unsafe {
            item.addObserver_forKeyPath_options_context(
                &observer,
                ns_string!("visible"),
                objc2_foundation::NSKeyValueObservingOptions::empty(),
                std::ptr::null_mut(),
            );
        }

        Self {
            item,
            observer,
            hops: RefCell::default(),
        }
    }

    pub fn is_visible(&self) -> bool {
        self.item.isVisible()
    }

    pub fn show(&self, mtm: MainThreadMarker, icon: &Icon, status: &str) {
        let Some(button) = self.item.button(mtm) else {
            return;
        };
        let label = NSString::from_str(&format!("FleetFrog, {status}"));

        button.setImage(Some(&icon.image()));
        button.setAccessibilityLabel(Some(&label));

        if icon.busy && !reduces_motion() {
            self.hops
                .borrow_mut()
                .get_or_insert_with(|| keep_hopping(button.into_super().into_super().into_super()));
        } else {
            self.stop_hopping();
        }
    }

    fn stop_hopping(&self) {
        if let Some(hops) = self.hops.take() {
            hops.invalidate();
        }
    }
}

impl Drop for StatusItem {
    fn drop(&mut self) {
        self.stop_hopping();

        unsafe {
            self.item
                .removeObserver_forKeyPath(&self.observer, ns_string!("visible"));
        }
        NSStatusBar::systemStatusBar().removeStatusItem(&self.item);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Icon {
    pub style: IconStyle,
    pub mood: Mood,
    pub busy: bool,
}

impl Icon {
    fn image(self) -> Retained<NSImage> {
        match self.style {
            IconStyle::Mono => mono_icon(),
            IconStyle::Colour => colour_icon(self.mood),
        }
    }
}

fn keep_position_from_before_the_app(name: &str) {
    let key = NSString::from_str(&format!("NSStatusItem Preferred Position {name}"));
    let settings = NSUserDefaults::standardUserDefaults();

    if settings.objectForKey(&key).is_some() {
        return;
    }

    if let Some(position) = settings
        .persistentDomainForName(ns_string!("fleetfrog"))
        .and_then(|before| before.objectForKey(&key))
    {
        unsafe { settings.setObject_forKey(Some(&position), &key) };
    }
}

fn reduces_motion() -> bool {
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
}

fn keep_hopping(button: Retained<NSView>) -> Retained<NSTimer> {
    let block = RcBlock::new(move |_: NonNull<NSTimer>| hop(&button));

    unsafe {
        let hops = NSTimer::timerWithTimeInterval_repeats_block(SECONDS_BETWEEN_HOPS, true, &block);

        NSRunLoop::mainRunLoop().addTimer_forMode(&hops, NSRunLoopCommonModes);
        hops.fire();
        hops
    }
}

fn hop(button: &NSView) {
    button.setWantsLayer(true);

    let layer: Option<Retained<AnyObject>> = unsafe { msg_send![button, layer] };
    let Some(layer) = layer else {
        return;
    };
    let flipped = button.isFlipped();
    let floor = if flipped {
        button.bounds().size.height - FROG_FLOOR
    } else {
        FROG_FLOOR
    };
    let up = if flipped { -1.0 } else { 1.0 };
    let moves: Vec<f64> = HOP_HEIGHTS
        .iter()
        .zip(HOP_SQUASHES)
        .map(|(height, squash)| up * height + floor * (1.0 - squash))
        .collect();
    let steps = NSArray::from_retained_slice(&[
        keyframes("transform.translation.y", &moves),
        keyframes("transform.scale.y", &HOP_SQUASHES),
    ]);

    unsafe {
        let group: Retained<AnyObject> = msg_send![class!(CAAnimationGroup), animation];
        let _: () = msg_send![&*group, setAnimations: &*steps];
        let _: () = msg_send![&*group, setDuration: HOP_SECONDS];
        let _: () = msg_send![&*layer, addAnimation: &*group, forKey: ns_string!("hop")];
    }
}

fn keyframes(property: &str, values: &[f64]) -> Retained<AnyObject> {
    let numbers = |values: &[f64]| {
        let values: Vec<_> = values.iter().copied().map(NSNumber::new_f64).collect();

        NSArray::from_retained_slice(&values)
    };
    let property = NSString::from_str(property);

    unsafe {
        let frames: Retained<AnyObject> =
            msg_send![class!(CAKeyframeAnimation), animationWithKeyPath: &*property];
        let _: () = msg_send![&*frames, setValues: &*numbers(values)];
        let _: () = msg_send![&*frames, setKeyTimes: &*numbers(&HOP_TIMES)];
        let _: () = msg_send![&*frames, setDuration: HOP_SECONDS];

        frames
    }
}
