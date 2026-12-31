use std::ffi::OsString;
use std::io::{Error, ErrorKind, Result};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use windows_service::service::{
    Service, ServiceAccess, ServiceAction, ServiceActionType, ServiceErrorControl,
    ServiceFailureActions, ServiceFailureResetPeriod, ServiceInfo, ServiceSidType,
    ServiceStartType, ServiceState, ServiceType,
};
use windows_service::service_manager::ServiceManager;
use windows_sys::Win32::Foundation::{
    ERROR_SERVICE_ALREADY_RUNNING, ERROR_SERVICE_NOT_ACTIVE, LocalFree,
};
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{
    DACL_SECURITY_INFORMATION, LookupAccountNameW, SetKernelObjectSecurity,
};
use windows_sys::Win32::System::Services::{
    ChangeServiceConfig2W, SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO,
    SERVICE_REQUIRED_PRIVILEGES_INFOW, SetServiceObjectSecurity,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, PROCESS_TERMINATE, TerminateProcess,
};

use super::NAME;
use crate::files::AccessRules;
use crate::windows_text::wide;

const RESTART_AFTER: Duration = Duration::from_secs(10);
const LONGEST_CHANGE: Duration = Duration::from_secs(30);
const BETWEEN_CHECKS: Duration = Duration::from_millis(200);
const LONGEST_SID: usize = 68;
const ALL_OF_A_PROCESS: &str = "0x1fffff";

const WINDOWS_DEFAULT_SERVICE_ACCESS: &str = "D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)";

pub struct Definition {
    pub name: &'static str,
    display_name: &'static str,
    description: &'static str,
    command: &'static str,
    restarts_after_failure: bool,
}

pub const AGENT: Definition = Definition {
    name: NAME,
    display_name: "FleetFrog agent",
    description: "Reports this computer's CPU, memory and disk use to FleetFrog.",
    command: "service",
    restarts_after_failure: true,
};

pub const UPDATER: Definition = Definition {
    name: "FleetFrogUpdater",
    display_name: "FleetFrog updater",
    description: "Installs new versions of the FleetFrog agent and puts the old one back if they don't work.",
    command: "updater",
    restarts_after_failure: false,
};

impl Definition {
    fn account(&self) -> String {
        format!(r"NT SERVICE\{}", self.name)
    }

    fn info(&self, program: &str) -> ServiceInfo {
        ServiceInfo {
            name: self.name.into(),
            display_name: self.display_name.into(),
            service_type: ServiceType::OWN_PROCESS,
            start_type: ServiceStartType::AutoStart,
            error_control: ServiceErrorControl::Normal,
            executable_path: PathBuf::from(program),
            launch_arguments: vec![OsString::from("agent"), OsString::from(self.command)],
            dependencies: Vec::new(),
            account_name: Some(self.account().into()),
            account_password: None,
        }
    }

    pub fn define(
        &self,
        manager: &ServiceManager,
        existing: Option<Service>,
        program: &str,
    ) -> windows_service::Result<Service> {
        let info = self.info(program);
        let service = match existing {
            Some(service) => {
                service.change_config(&info)?;
                service
            }
            None => manager.create_service(&info, ServiceAccess::ALL_ACCESS)?,
        };

        service.set_description(self.description)?;
        service.set_config_service_sid_info(ServiceSidType::Unrestricted)?;

        if self.restarts_after_failure {
            service.update_failure_actions(ServiceFailureActions {
                reset_period: ServiceFailureResetPeriod::Never,
                reboot_msg: None,
                command: None,
                actions: Some(vec![ServiceAction {
                    action_type: ServiceActionType::Restart,
                    delay: RESTART_AFTER,
                }]),
            })?;
        }

        drop_unneeded_privileges(&service).map_err(windows_service::Error::Winapi)?;
        Ok(service)
    }

    pub fn sid(&self) -> Result<String> {
        let mut sid = [0u64; LONGEST_SID.div_ceil(size_of::<u64>())];
        let mut sid_length = size_of_val(&sid) as u32;
        let mut domain = [0u16; 256];
        let mut domain_length = domain.len() as u32;
        let mut kind = 0;
        let mut text = std::ptr::null_mut();

        unsafe {
            if LookupAccountNameW(
                std::ptr::null(),
                wide(&self.account()).as_ptr(),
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
}

pub fn also_allow(service: &Service, rights: &str, sid: &str) -> Result<()> {
    let access = AccessRules::described_by(&format!(
        "{WINDOWS_DEFAULT_SERVICE_ACCESS}(A;;{rights};;;{sid})"
    ))?;
    let changed = unsafe {
        SetServiceObjectSecurity(
            service.raw_handle(),
            DACL_SECURITY_INFORMATION,
            access.descriptor(),
        )
    };

    if changed == 0 {
        Err(Error::last_os_error())
    } else {
        Ok(())
    }
}

pub fn let_updater_end_this_process() -> Result<()> {
    let access = AccessRules::described_by(&format!(
        "D:P(A;;{ALL_OF_A_PROCESS};;;SY)(A;;{ALL_OF_A_PROCESS};;;BA)(A;;{ALL_OF_A_PROCESS};;;{})(A;;{PROCESS_TERMINATE:#x};;;{})",
        AGENT.sid()?,
        UPDATER.sid()?,
    ))?;
    let changed = unsafe {
        SetKernelObjectSecurity(
            GetCurrentProcess(),
            DACL_SECURITY_INFORMATION,
            access.descriptor(),
        )
    };

    if changed == 0 {
        Err(Error::last_os_error())
    } else {
        Ok(())
    }
}

fn open_to_end(process: u32) -> Result<OwnedHandle> {
    let process = unsafe { OpenProcess(PROCESS_TERMINATE, 0, process) };

    if process.is_null() {
        Err(Error::last_os_error())
    } else {
        Ok(unsafe { OwnedHandle::from_raw_handle(process) })
    }
}

fn end_process(process: &OwnedHandle) -> Result<()> {
    if unsafe { TerminateProcess(process.as_raw_handle(), 1) } == 0 {
        Err(Error::last_os_error())
    } else {
        Ok(())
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

fn is(error: &windows_service::Error, code: u32) -> bool {
    matches!(error, windows_service::Error::Winapi(error) if error.raw_os_error() == Some(code as i32))
}

fn wait_until_started(service: &Service) -> windows_service::Result<()> {
    wait_until(service, |state| state != ServiceState::StartPending)
}

pub fn start(service: &Service) -> windows_service::Result<()> {
    wait_until(service, |state| state != ServiceState::StopPending)?;

    match service.start::<&str>(&[]) {
        Err(error) if !is(&error, ERROR_SERVICE_ALREADY_RUNNING) => return Err(error),
        _ => {}
    }

    wait_until_started(service)
}

pub fn stop(service: &Service) -> windows_service::Result<()> {
    wait_until_started(service)?;

    match service.stop() {
        Err(error) if is(&error, ERROR_SERVICE_NOT_ACTIVE) => return Ok(()),
        Err(error) if service.query_status()?.current_state != ServiceState::StopPending => {
            return Err(error);
        }
        _ => {}
    }

    wait_until(service, |state| state == ServiceState::Stopped)
}

pub fn stop_or_end(service: &Service) -> windows_service::Result<()> {
    let _ = wait_until_started(service);
    let process = service.query_status()?.process_id.map(open_to_end);

    let Err(slow) = stop(service) else {
        return Ok(());
    };
    let Some(process) = process else {
        return Err(slow);
    };
    let ended = process.and_then(|process| end_process(&process));

    wait_until(service, |state| state == ServiceState::Stopped)
        .map_err(|error| ended.err().map_or(error, windows_service::Error::Winapi))
}
