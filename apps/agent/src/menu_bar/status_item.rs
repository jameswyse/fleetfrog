use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2_app_kit::{
    NSImage, NSMenu, NSStatusBar, NSStatusBarButton, NSStatusItem, NSStatusItemBehavior,
};
use objc2_foundation::{
    NSNumber, NSObject, NSObjectNSKeyValueObserverRegistration, NSString, NSUserDefaults, ns_string,
};

pub struct StatusItem {
    item: Retained<NSStatusItem>,
    observer: Retained<NSObject>,
}

impl StatusItem {
    pub fn new(name: &str, width: f64, menu: &NSMenu, observer: Retained<NSObject>) -> Self {
        let item = NSStatusBar::systemStatusBar().statusItemWithLength(width);

        item.setAutosaveName(Some(&NSString::from_str(name)));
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

        Self { item, observer }
    }

    fn forget_name_so_macos_keeps_its_position(&self) {
        self.item.setAutosaveName(None);
    }

    pub fn is_visible(&self) -> bool {
        self.item.isVisible()
    }

    pub fn show(
        &self,
        mtm: MainThreadMarker,
        image: &NSImage,
    ) -> Option<Retained<NSStatusBarButton>> {
        let button = self.item.button(mtm)?;

        button.setImage(Some(image));
        Some(button)
    }
}

impl Drop for StatusItem {
    fn drop(&mut self) {
        unsafe {
            self.item
                .removeObserver_forKeyPath(&self.observer, ns_string!("visible"));
        }
        self.forget_name_so_macos_keeps_its_position();
        NSStatusBar::systemStatusBar().removeStatusItem(&self.item);
    }
}

pub fn position_key(name: &str) -> Retained<NSString> {
    NSString::from_str(&format!("NSStatusItem Preferred Position {name}"))
}

pub fn saved_position(name: &str) -> Option<f64> {
    NSUserDefaults::standardUserDefaults()
        .objectForKey(&position_key(name))
        .and_then(|position| position.downcast::<NSNumber>().ok())
        .map(|position| position.as_f64())
}

pub fn save_position(name: &str, position: f64) {
    unsafe {
        NSUserDefaults::standardUserDefaults()
            .setObject_forKey(Some(&NSNumber::new_f64(position)), &position_key(name));
    }
}
