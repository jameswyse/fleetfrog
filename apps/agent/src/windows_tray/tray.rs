use std::io::Error;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::path::Path;
use std::time::{Duration, SystemTime};

use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS};
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime;
use windows_sys::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext,
};

use crate::Places;
use crate::face::Face;
use crate::icon::TrayIcon;
use crate::status::{ServiceStatus, read_status};
use crate::windows_text::wide;

const TRIES_TO_RESTART: u32 = 20;
const BETWEEN_TRIES: Duration = Duration::from_secs(3);

fn claim_this_desktop() -> Option<OwnedHandle> {
    let claimed =
        unsafe { CreateMutexW(std::ptr::null(), 0, wide(r"Local\FleetFrogTray").as_ptr()) };
    let error = Error::last_os_error();

    if claimed.is_null() {
        return None;
    }

    if error.raw_os_error() == Some(ERROR_ALREADY_EXISTS as i32) {
        unsafe { CloseHandle(claimed) };
        return None;
    }

    Some(unsafe { OwnedHandle::from_raw_handle(claimed) })
}

fn awake_for() -> Duration {
    let mut tenths_of_a_microsecond = 0;

    unsafe { QueryUnbiasedInterruptTime(&mut tenths_of_a_microsecond) };
    Duration::from_micros(tenths_of_a_microsecond / 10)
}

fn changed_at(program: &Path) -> Option<SystemTime> {
    std::fs::metadata(program).ok()?.modified().ok()
}

#[expect(
    clippy::disallowed_methods,
    reason = "the tray program has no console, so starting it opens no window"
)]
fn start(program: &Path) {
    for _ in 0..TRIES_TO_RESTART {
        if std::process::Command::new(program).spawn().is_ok() {
            return;
        }

        std::thread::sleep(BETWEEN_TRIES);
    }
}

fn was_removed(places: &Places) -> bool {
    Path::new(&places.activity())
        .try_exists()
        .is_ok_and(|exists| !exists)
}

pub fn run() {
    let (Some(claim), Ok(places), Ok(program)) = (
        claim_this_desktop(),
        Places::find(),
        std::env::current_exe(),
    ) else {
        return;
    };
    let started_from = changed_at(&program);

    unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };

    let Some(mut icon) = TrayIcon::new() else {
        return;
    };

    let mut face = Face::default();

    while !was_removed(&places) {
        match read_status(&places) {
            Ok(ServiceStatus::NotInstalled) => return,
            Ok(status) => icon.show(face.for_status(status, awake_for()), status),
            Err(_) => {}
        }

        let replaced = changed_at(&program)
            .is_some_and(|changed| started_from.is_some_and(|started| started != changed));

        if replaced {
            drop(icon);
            drop(claim);
            start(&program);
            return;
        }

        if !icon.wait_for_next_check() {
            return;
        }
    }
}
