use std::io::Error;

use windows_sys::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, WAIT_OBJECT_0};
use windows_sys::Win32::Security::{
    GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetExitCodeProcess, INFINITE, OpenProcessToken, WaitForSingleObject,
};
use windows_sys::Win32::UI::Shell::{
    SEE_MASK_NOCLOSEPROCESS, SEE_MASK_NOZONECHECKS, SHELLEXECUTEINFOW, ShellExecuteExW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

use super::setup::{SetupStopped, Step};
use crate::windows_text::wide;

pub fn is_approved() -> bool {
    let mut token = std::ptr::null_mut();
    let mut elevation = TOKEN_ELEVATION::default();
    let mut length = 0;

    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return false;
        }

        let read = GetTokenInformation(
            token,
            TokenElevation,
            (&raw mut elevation).cast(),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut length,
        );

        CloseHandle(token);
        read != 0 && elevation.TokenIsElevated != 0
    }
}

pub fn run_approved(arguments: &str) -> Result<(), SetupStopped> {
    let program = std::env::current_exe().map_err(|error| Step::Approval.stopped(error))?;
    let (verb, program, arguments) = (
        wide("runas"),
        wide(&program.to_string_lossy()),
        wide(arguments),
    );
    let mut request = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOZONECHECKS,
        lpVerb: verb.as_ptr(),
        lpFile: program.as_ptr(),
        lpParameters: arguments.as_ptr(),
        nShow: SW_HIDE,
        ..Default::default()
    };

    if unsafe { ShellExecuteExW(&mut request) } == 0 {
        let error = Error::last_os_error();

        return Err(if error.raw_os_error() == Some(ERROR_CANCELLED as i32) {
            Step::Declined
        } else {
            Step::Approval
        }
        .stopped(error));
    }

    let mut code = 0;
    let finished = unsafe {
        let finished = WaitForSingleObject(request.hProcess, INFINITE) == WAIT_OBJECT_0
            && GetExitCodeProcess(request.hProcess, &mut code) != 0;

        CloseHandle(request.hProcess);
        finished
    };

    if finished {
        SetupStopped::from_exit_code(code)
    } else {
        Err(Step::Approval.stopped(Error::last_os_error()))
    }
}
