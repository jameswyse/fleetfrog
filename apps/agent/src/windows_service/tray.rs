use std::ffi::OsString;
use std::io::{Error, Result};
use std::os::windows::ffi::OsStringExt;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;

use windows_sys::Win32::Foundation::MAX_PATH;
use windows_sys::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
use windows_sys::Win32::UI::WindowsAndMessaging::GetShellWindow;

use super::{Places, TRAY};

pub fn tray_beside_this_program() -> Result<PathBuf> {
    Ok(std::env::current_exe()?.with_file_name(TRAY))
}

fn windows_folder() -> Result<PathBuf> {
    let mut path = [0; MAX_PATH as usize];
    let length =
        unsafe { GetSystemWindowsDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;

    match path.get(..length) {
        Some(path) if length > 0 => Ok(OsString::from_wide(path).into()),
        _ => Err(Error::last_os_error()),
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "this starts Explorer with CREATE_NO_WINDOW"
)]
fn start_without_administrator_rights(program: &str) -> Result<()> {
    let windows = windows_folder()?;

    std::process::Command::new(windows.join("explorer.exe"))
        .arg(program)
        .current_dir(windows)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()?;
    Ok(())
}

pub fn show_tray(places: &Places) {
    let someone_has_a_taskbar_here = !unsafe { GetShellWindow() }.is_null();

    if someone_has_a_taskbar_here {
        let _ = start_without_administrator_rights(&places.tray());
    }
}
