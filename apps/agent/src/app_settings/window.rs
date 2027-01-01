use std::ffi::{CStr, CString, c_char};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use dispatch2::DispatchQueue;
use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2_app_kit::NSImage;

use crate::menu_bar::{LIMIT_TOOLS, Mood, colour_icon, mono_icon, tool_mark};

const CHECK_CLOSED_EVERY: Duration = Duration::from_millis(50);
static IS_OPEN: AtomicBool = AtomicBool::new(false);
static IS_CLOSED_FOR_GOOD: AtomicBool = AtomicBool::new(false);

unsafe extern "C" {
    fn fleetfrog_check_location(
        identifier: *const c_char,
        service: *const c_char,
        open_here: extern "C" fn(bool),
    );
    fn fleetfrog_can_start(service: *const c_char) -> bool;
    fn fleetfrog_open_settings();
    fn fleetfrog_open_setup();
    fn fleetfrog_close_settings();
}

pub fn check_location(_: MainThreadMarker, open_here: extern "C" fn(bool)) {
    let identifier = CString::new(crate::installed_app::identifier()).unwrap();
    let service = crate::service::launch_agent().map(|agent| CString::new(agent.path).unwrap());
    unsafe {
        fleetfrog_check_location(
            identifier.as_ptr(),
            service
                .as_ref()
                .map_or(std::ptr::null(), |path| path.as_ptr()),
            open_here,
        )
    }
}

pub fn can_start(path: String) -> bool {
    let service = CString::new(path).unwrap();
    unsafe { fleetfrog_can_start(service.as_ptr()) }
}

pub fn open(_: MainThreadMarker) {
    if IS_CLOSED_FOR_GOOD.load(Ordering::Relaxed) {
        return;
    }

    IS_OPEN.store(true, Ordering::Relaxed);
    if super::setup::needed() {
        unsafe { fleetfrog_open_setup() };
    } else {
        unsafe { fleetfrog_open_settings() };
    }
}

pub fn close_for_good() {
    IS_CLOSED_FOR_GOOD.store(true, Ordering::Relaxed);
    DispatchQueue::main().exec_async(|| unsafe { fleetfrog_close_settings() });

    while is_open() {
        std::thread::sleep(CHECK_CLOSED_EVERY);
    }
}

pub fn is_open() -> bool {
    IS_OPEN.load(Ordering::Relaxed)
}

#[unsafe(no_mangle)]
extern "C" fn fleetfrog_settings_closed() {
    IS_OPEN.store(false, Ordering::Relaxed);
    crate::menu_bar::show_links(false);
    crate::menu_bar::leave_when_unused();
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fleetfrog_settings(choice: *const c_char) -> *mut c_char {
    let choice = (!choice.is_null())
        .then(|| unsafe { CStr::from_ptr(choice) }.to_str())
        .and_then(Result::ok);

    crate::menu_bar::read_blocked(|blocked| {
        super::LATEST.lock().unwrap().notifications_blocked = blocked;
    });
    CString::new(super::answer(choice)).unwrap().into_raw()
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fleetfrog_free_settings(settings: *mut c_char) {
    drop(unsafe { CString::from_raw(settings) });
}

#[unsafe(no_mangle)]
extern "C" fn fleetfrog_frog(colour: bool) -> *mut NSImage {
    Retained::into_raw(if colour {
        colour_icon(Mood::Well)
    } else {
        mono_icon()
    })
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fleetfrog_tool_mark(tool: *const c_char) -> *mut NSImage {
    let tool = unsafe { CStr::from_ptr(tool) };

    LIMIT_TOOLS
        .into_iter()
        .find(|known| known.as_bytes() == tool.to_bytes())
        .map_or(std::ptr::null_mut(), |tool| {
            Retained::into_raw(tool_mark(tool))
        })
}
