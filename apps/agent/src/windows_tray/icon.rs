use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{HWND, POINT};
use windows_sys::Win32::Graphics::Gdi::{MONITOR_DEFAULTTOPRIMARY, MonitorFromPoint};
use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, GetSystemMetricsForDpi, MDT_EFFECTIVE_DPI};
use windows_sys::Win32::UI::Shell::{
    NIF_ICON, NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW, Shell_NotifyIconW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyIcon, DestroyWindow, DispatchMessageW, GetMessageW, IsWindow, MSG,
    SM_CXSMICON, SetTimer, USER_DEFAULT_SCREEN_DPI, WM_TIMER,
};

use crate::drawing::draw_frog;
use crate::status::ServiceStatus;
use crate::windows_text::wide;

const CHECK_EVERY_MILLISECONDS: u32 = 3_000;

pub struct TrayIcon {
    window: HWND,
    shown: Option<(ServiceStatus, ServiceStatus, i32)>,
}

fn describe(status: ServiceStatus) -> &'static str {
    match status {
        ServiceStatus::Connected => "FleetFrog is connected",
        ServiceStatus::Disconnected => "FleetFrog can't reach the hub",
        ServiceStatus::Stopped | ServiceStatus::NotInstalled => "FleetFrog is stopped",
    }
}

fn size_on_the_taskbar() -> i32 {
    let (mut dpi, mut same) = (USER_DEFAULT_SCREEN_DPI, 0);

    unsafe {
        let main_screen = MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY);

        GetDpiForMonitor(main_screen, MDT_EFFECTIVE_DPI, &mut dpi, &mut same);
        GetSystemMetricsForDpi(SM_CXSMICON, dpi)
    }
}

impl TrayIcon {
    pub fn new() -> Option<Self> {
        let window = unsafe {
            CreateWindowExW(
                0,
                wide("STATIC").as_ptr(),
                wide("FleetFrog").as_ptr(),
                0,
                0,
                0,
                0,
                0,
                null_mut(),
                null_mut(),
                null_mut(),
                null(),
            )
        };

        if window.is_null() {
            return None;
        }

        unsafe { SetTimer(window, 1, CHECK_EVERY_MILLISECONDS, None) };
        Some(Self {
            window,
            shown: None,
        })
    }

    fn data(&self) -> NOTIFYICONDATAW {
        NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: self.window,
            uID: 1,
            ..Default::default()
        }
    }

    fn is_still_there(&self) -> bool {
        unsafe { Shell_NotifyIconW(NIM_MODIFY, &self.data()) != 0 }
    }

    pub fn show(&mut self, face: ServiceStatus, status: ServiceStatus) {
        let size = size_on_the_taskbar();
        let wanted = (face, status, size);

        if self.shown == Some(wanted) && self.is_still_there() {
            return;
        }

        let Some(icon) = draw_frog(face, size) else {
            return;
        };
        let mut data = NOTIFYICONDATAW {
            uFlags: NIF_ICON | NIF_TIP,
            hIcon: icon,
            ..self.data()
        };

        for (to, unit) in data.szTip.iter_mut().zip(wide(describe(status))) {
            *to = unit;
        }

        let shown = unsafe {
            let shown =
                Shell_NotifyIconW(NIM_MODIFY, &data) != 0 || Shell_NotifyIconW(NIM_ADD, &data) != 0;

            DestroyIcon(icon);
            shown
        };

        self.shown = shown.then_some(wanted);
    }

    pub fn wait_for_next_check(&self) -> bool {
        let mut message = MSG::default();

        while unsafe {
            IsWindow(self.window) != 0 && GetMessageW(&mut message, null_mut(), 0, 0) > 0
        } {
            if message.message == WM_TIMER {
                return true;
            }

            unsafe { DispatchMessageW(&message) };
        }

        false
    }
}

impl Drop for TrayIcon {
    fn drop(&mut self) {
        unsafe {
            Shell_NotifyIconW(NIM_DELETE, &self.data());
            DestroyWindow(self.window);
        }
    }
}
