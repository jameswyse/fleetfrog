use std::ffi::OsString;
use std::io::{Error, ErrorKind, Result};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use windows_service::service::{
    Service, ServiceAccess, ServiceAction, ServiceActionType, ServiceErrorControl,
    ServiceFailureActions, ServiceFailureResetPeriod, ServiceInfo, ServiceSidType,
    ServiceStartType, ServiceState, ServiceType,
};
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_sys::Win32::Foundation::{ERROR_SERVICE_NOT_ACTIVE, ERROR_SUCCESS, LocalFree};
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::LookupAccountNameW;
use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_DELAY_UNTIL_REBOOT, MoveFileExW};
use windows_sys::Win32::System::Registry::{
    HKEY_LOCAL_MACHINE, REG_SZ, RegDeleteKeyValueW, RegSetKeyValueW,
};
use windows_sys::Win32::System::Services::{
    ChangeServiceConfig2W, SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO,
    SERVICE_REQUIRED_PRIVILEGES_INFOW,
};

use super::status::is_missing;
use super::{NAME, Places, tray_beside_this_program};
use crate::config::{load_pairing, pairing_file};
use crate::files::{AccessRules, create_folder, protect_folder, replace_file};
use crate::windows_text::wide;

const RESTART_AFTER: Duration = Duration::from_secs(10);
const LONGEST_CHANGE: Duration = Duration::from_secs(30);
const LONGEST_WAIT_FOR_TRAY: Duration = Duration::from_secs(10);
const BETWEEN_CHECKS: Duration = Duration::from_millis(200);
const AT_SIGN_IN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const LONGEST_SID: usize = 68;

const ADMINISTRATORS_AND_WINDOWS: &str = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Approval = 1,
    Declined,
    Link,
    Folder,
    Pairing,
    NotPaired,
    Stop,
    Service,
    Program,
    Key,
    Start,
    Remove,
    Tray,
}

const STEPS: [Step; 13] = [
    Step::Approval,
    Step::Declined,
    Step::Link,
    Step::Folder,
    Step::Pairing,
    Step::NotPaired,
    Step::Stop,
    Step::Service,
    Step::Program,
    Step::Key,
    Step::Start,
    Step::Remove,
    Step::Tray,
];

#[derive(Debug)]
pub struct SetupStopped {
    pub step: Option<Step>,
    pub error: Error,
}

impl Step {
    pub fn stopped(self, error: Error) -> SetupStopped {
        SetupStopped {
            step: Some(self),
            error,
        }
    }
}

impl SetupStopped {
    pub fn exit_code(&self) -> i32 {
        let step = self.step.map_or(0, |step| step as i32);
        let error = self.error.raw_os_error().unwrap_or(0) & 0xFFFF;

        step << 16 | error
    }

    pub fn from_exit_code(code: u32) -> std::result::Result<(), SetupStopped> {
        if code == 0 {
            return Ok(());
        }

        let step = STEPS.into_iter().find(|step| *step as u32 == code >> 16);
        let error = match (step, code & 0xFFFF) {
            (Some(_), 0) => Error::other("Windows gave no reason"),
            (Some(_), error) => Error::from_raw_os_error(error as i32),
            (None, _) => Error::other(format!("exit code {code:#x}")),
        };

        Err(SetupStopped { step, error })
    }
}

trait During<T> {
    fn during(self, step: Step) -> std::result::Result<T, SetupStopped>;
}

impl<T> During<T> for Result<T> {
    fn during(self, step: Step) -> std::result::Result<T, SetupStopped> {
        self.map_err(|error| step.stopped(error))
    }
}

impl<T> During<T> for windows_service::Result<T> {
    fn during(self, step: Step) -> std::result::Result<T, SetupStopped> {
        self.map_err(|error| {
            step.stopped(match error {
                windows_service::Error::Winapi(error) => error,
                error => Error::other(error),
            })
        })
    }
}

fn unless_missing(result: Result<()>) -> Result<()> {
    match result {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn is_link(path: &str) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|found| found.file_type().is_symlink())
}

fn delete_at_restart(path: &str) -> Result<()> {
    let marked = unsafe {
        MoveFileExW(
            wide(path).as_ptr(),
            std::ptr::null(),
            MOVEFILE_DELAY_UNTIL_REBOOT,
        )
    };

    if marked == 0 {
        Err(Error::last_os_error())
    } else {
        Ok(())
    }
}

fn remove_program(program: &str) -> Result<()> {
    match unless_missing(std::fs::remove_file(program)) {
        Ok(()) => Ok(()),
        Err(_) => {
            let aside = format!("{program}.{}.old", crate::random_suffix());

            std::fs::rename(program, &aside)?;

            let _ = delete_at_restart(&aside);

            Ok(())
        }
    }
}

fn save_program(contents: &[u8], program: &str) -> Result<()> {
    let access = AccessRules::described_by("O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)")?;
    let staged = format!("{program}.{}.new", crate::random_suffix());
    let saved = replace_file(&staged, contents, &access)
        .and_then(|()| remove_program(program))
        .and_then(|()| std::fs::rename(&staged, program));

    if saved.is_err() {
        let _ = std::fs::remove_file(&staged);
    }

    saved
}

fn remove_tray(tray: &str) -> Result<()> {
    let deadline = Instant::now() + LONGEST_WAIT_FOR_TRAY;

    while unless_missing(std::fs::remove_file(tray)).is_err() && Instant::now() < deadline {
        std::thread::sleep(BETWEEN_CHECKS);
    }

    remove_program(tray)
}

fn from_windows(result: u32) -> Result<()> {
    if result == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(Error::from_raw_os_error(result as i32))
    }
}

fn start_tray_at_sign_in(tray: &str) -> Result<()> {
    let command = wide(&format!("\"{tray}\""));

    from_windows(unsafe {
        RegSetKeyValueW(
            HKEY_LOCAL_MACHINE,
            wide(AT_SIGN_IN).as_ptr(),
            wide(NAME).as_ptr(),
            REG_SZ,
            command.as_ptr().cast(),
            size_of_val(command.as_slice()) as u32,
        )
    })
}

fn install_tray(places: &Places) -> Result<()> {
    let program = std::fs::read(tray_beside_this_program()?)?;

    save_program(&program, &places.tray())?;
    start_tray_at_sign_in(&places.tray())
}

fn forget_tray_at_sign_in() -> Result<()> {
    unless_missing(from_windows(unsafe {
        RegDeleteKeyValueW(
            HKEY_LOCAL_MACHINE,
            wide(AT_SIGN_IN).as_ptr(),
            wide(NAME).as_ptr(),
        )
    }))
}

fn wait_until(
    service: &Service,
    reached: impl Fn(ServiceState) -> bool,
) -> windows_service::Result<()> {
    let deadline = Instant::now() + LONGEST_CHANGE;

    while !reached(service.query_status()?.current_state) {
        if Instant::now() > deadline {
            return Err(windows_service::Error::Winapi(ErrorKind::TimedOut.into()));
        }

        std::thread::sleep(BETWEEN_CHECKS);
    }

    Ok(())
}

fn stop(service: &Service) -> windows_service::Result<()> {
    match service.stop() {
        Err(windows_service::Error::Winapi(error))
            if error.raw_os_error() == Some(ERROR_SERVICE_NOT_ACTIVE as i32) =>
        {
            return Ok(());
        }
        Err(error) if service.query_status()?.current_state != ServiceState::StopPending => {
            return Err(error);
        }
        _ => {}
    }

    wait_until(service, |state| state == ServiceState::Stopped)
}

fn account() -> String {
    format!(r"NT SERVICE\{NAME}")
}

fn definition(program: String) -> ServiceInfo {
    ServiceInfo {
        name: NAME.into(),
        display_name: "FleetFrog agent".into(),
        service_type: ServiceType::OWN_PROCESS,
        start_type: ServiceStartType::AutoStart,
        error_control: ServiceErrorControl::Normal,
        executable_path: PathBuf::from(program),
        launch_arguments: vec![OsString::from("agent"), OsString::from("service")],
        dependencies: Vec::new(),
        account_name: Some(account().into()),
        account_password: None,
    }
}

fn drop_unneeded_privileges(service: &Service) -> Result<()> {
    let mut only_traverse_folders: Vec<u16> =
        "SeChangeNotifyPrivilege\0\0".encode_utf16().collect();
    let kept = SERVICE_REQUIRED_PRIVILEGES_INFOW {
        pmszRequiredPrivileges: only_traverse_folders.as_mut_ptr(),
    };
    let changed = unsafe {
        ChangeServiceConfig2W(
            service.raw_handle(),
            SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO,
            (&raw const kept).cast(),
        )
    };

    if changed == 0 {
        Err(Error::last_os_error())
    } else {
        Ok(())
    }
}

fn define_service(
    manager: &ServiceManager,
    existing: Option<Service>,
    program: String,
) -> windows_service::Result<Service> {
    let definition = definition(program);
    let service = match existing {
        Some(service) => {
            service.change_config(&definition)?;
            service
        }
        None => manager.create_service(&definition, ServiceAccess::ALL_ACCESS)?,
    };

    service.set_description("Reports this computer's CPU, memory and disk use to FleetFrog.")?;
    service.set_config_service_sid_info(ServiceSidType::Unrestricted)?;
    service.update_failure_actions(ServiceFailureActions {
        reset_period: ServiceFailureResetPeriod::Never,
        reboot_msg: None,
        command: None,
        actions: Some(vec![ServiceAction {
            action_type: ServiceActionType::Restart,
            delay: RESTART_AFTER,
        }]),
    })?;
    drop_unneeded_privileges(&service).map_err(windows_service::Error::Winapi)?;

    Ok(service)
}

fn service_sid() -> Result<String> {
    let mut sid = [0u64; LONGEST_SID.div_ceil(size_of::<u64>())];
    let mut sid_length = size_of_val(&sid) as u32;
    let mut domain = [0u16; 256];
    let mut domain_length = domain.len() as u32;
    let mut kind = 0;
    let mut text = std::ptr::null_mut();

    unsafe {
        if LookupAccountNameW(
            std::ptr::null(),
            wide(&account()).as_ptr(),
            sid.as_mut_ptr().cast(),
            &mut sid_length,
            domain.as_mut_ptr(),
            &mut domain_length,
            &mut kind,
        ) == 0
            || ConvertSidToStringSidW(sid.as_mut_ptr().cast(), &mut text) == 0
        {
            return Err(Error::last_os_error());
        }

        let length = (0..).take_while(|index| *text.add(*index) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));

        LocalFree(text.cast());
        Ok(sid)
    }
}

fn save_key(places: &Places, sid: &str, pairing: Option<&str>) -> Result<()> {
    let settings = AccessRules::described_by(&format!(
        "{ADMINISTRATORS_AND_WINDOWS}(A;OICI;FRFX;;;{sid})"
    ))?;

    create_folder(&places.settings(), &settings)?;
    protect_folder(&places.settings(), &settings)?;

    if let Some(pairing) = pairing {
        let key =
            AccessRules::described_by(&format!("O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;{sid})"))?;

        replace_file(&places.pairing(), pairing.as_bytes(), &key)?;
    }

    let activity = AccessRules::described_by(&format!(
        "{ADMINISTRATORS_AND_WINDOWS}(A;OICI;0x1301bf;;;{sid})(A;OICI;FRFX;;;BU)"
    ))?;

    create_folder(&places.activity(), &activity)
}

pub fn finish_install(settings: &str) -> std::result::Result<(), SetupStopped> {
    let places = Places::find().during(Step::Folder)?;
    let folder = places.folder();

    if is_link(&folder) {
        return Err(Step::Link.stopped(Error::other("a link")));
    }

    let moved = load_pairing(&format!(r"{settings}\agent.json"))
        .map_err(|error| Step::Pairing.stopped(Error::other(error.message)))?
        .map(|pairing| pairing_file(&pairing));

    let agent = std::env::current_exe()
        .and_then(std::fs::read)
        .during(Step::Program)?;
    let programs =
        AccessRules::described_by(&format!("{ADMINISTRATORS_AND_WINDOWS}(A;OICI;FRFX;;;BU)"))
            .during(Step::Folder)?;

    create_folder(&folder, &programs).during(Step::Folder)?;
    protect_folder(&folder, &programs).during(Step::Folder)?;

    let manager = ServiceManager::local_computer(
        None::<&str>,
        ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE,
    )
    .during(Step::Service)?;
    let existing = match manager.open_service(NAME, ServiceAccess::ALL_ACCESS) {
        Ok(service) => {
            stop(&service).during(Step::Stop)?;
            Some(service)
        }
        Err(error) if is_missing(&error) => {
            if moved.is_none() {
                return Err(Step::NotPaired.stopped(Error::other("not paired")));
            }

            for leftover in [places.settings(), places.activity()] {
                unless_missing(std::fs::remove_dir_all(leftover)).during(Step::Folder)?;
            }

            None
        }
        Err(error) => return Err(error).during(Step::Service),
    };

    save_program(&agent, &places.program()).during(Step::Program)?;

    let service = define_service(&manager, existing, places.program()).during(Step::Service)?;

    service_sid()
        .and_then(|sid| save_key(&places, &sid, moved.as_deref()))
        .during(Step::Key)?;
    service.start::<&str>(&[]).during(Step::Start)?;
    wait_until(&service, |state| state != ServiceState::StartPending).during(Step::Start)?;

    install_tray(&places).during(Step::Tray)
}

fn remove_files(places: &Places) -> Result<()> {
    let folder = places.folder();

    if is_link(&folder) {
        return std::fs::remove_dir(&folder);
    }

    unless_missing(std::fs::remove_dir_all(places.settings()))?;
    unless_missing(std::fs::remove_dir_all(places.activity()))?;
    remove_program(&places.program())?;
    remove_tray(&places.tray())?;
    unless_missing(std::fs::remove_dir(&folder)).or_else(|_| delete_at_restart(&folder))
}

pub fn finish_uninstall() -> std::result::Result<(), SetupStopped> {
    let places = Places::find().during(Step::Folder)?;
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
        .during(Step::Service)?;

    match manager.open_service(NAME, ServiceAccess::ALL_ACCESS) {
        Ok(service) => {
            stop(&service).during(Step::Stop)?;
            service.delete().during(Step::Service)?;
        }
        Err(error) if is_missing(&error) => {}
        Err(error) => return Err(error).during(Step::Service),
    }

    let files = remove_files(&places).during(Step::Remove);
    let sign_in = forget_tray_at_sign_in().during(Step::Tray);

    files.and(sign_in)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_process_learns_the_step_and_the_reason_from_the_exit_code() {
        for step in STEPS {
            let stopped = step.stopped(Error::from_raw_os_error(5));
            let learned = SetupStopped::from_exit_code(stopped.exit_code() as u32).unwrap_err();

            assert_eq!(learned.step, Some(step));
            assert_eq!(learned.error.raw_os_error(), Some(5));
        }

        assert!(SetupStopped::from_exit_code(0).is_ok());

        let crashed = SetupStopped::from_exit_code(0xC000_0005).unwrap_err();

        assert_eq!(crashed.step, None);
        assert_eq!(crashed.error.to_string(), "exit code 0xc0000005");
    }
}
