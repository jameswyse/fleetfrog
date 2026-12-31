use std::io::{Error, Result};
use std::time::{Duration, Instant};

use windows_service::service::{Service, ServiceAccess};
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{
    HKEY_LOCAL_MACHINE, REG_SZ, RegDeleteKeyValueW, RegSetKeyValueW,
};

use super::programs::{
    built_in_tray, delete_at_restart, once_unlocked, remove_program, replace_program,
    replaced_programs, unless_missing,
};
use super::services::{AGENT, Definition, UPDATER, also_allow, start, stop};
use super::status::is_missing;
use super::{NAME, Places};
use crate::config::{AgentConfig, load_pairing, pairing_file};
use crate::files::{AccessRules, create_folder, protect_folder, replace_file};
use crate::hub::post_quantum;
use crate::windows_text::wide;

const LONGEST_WAIT_FOR_TRAY: Duration = Duration::from_secs(10);
const BETWEEN_CHECKS: Duration = Duration::from_millis(200);
const AT_SIGN_IN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

const ADMINISTRATORS_AND_WINDOWS: &str = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
const CHANGE: &str = "0x1301bf";
const START: &str = "RP";
const SEE_START_AND_STOP: &str = "LCRPWP";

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

fn is_link(path: &str) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|found| found.file_type().is_symlink())
}

fn save_program(contents: &[u8], program: &str, updater: &str) -> Result<()> {
    let access = AccessRules::described_by(&format!(
        "O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FRFX;;;BU)(A;;{CHANGE};;;{updater})"
    ))?;

    replace_program(program, |staged| replace_file(staged, contents, &access))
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

fn install_tray(places: &Places, updater: &str) -> Result<()> {
    save_program(built_in_tray()?, &places.tray(), updater)?;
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

struct Moved {
    pairing: AgentConfig,
    learned_certificate: Option<String>,
}

fn save_key(places: &Places, sid: &str, moved: Option<&Moved>) -> Result<()> {
    let settings = AccessRules::described_by(&format!(
        "{ADMINISTRATORS_AND_WINDOWS}(A;OICI;FRFX;;;{sid})"
    ))?;

    create_folder(&places.settings(), &settings)?;
    protect_folder(&places.settings(), &settings)?;

    if let Some(moved) = moved {
        let key =
            AccessRules::described_by(&format!("O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;{sid})"))?;

        replace_file(
            &places.pairing(),
            pairing_file(&moved.pairing).as_bytes(),
            &key,
        )?;

        if let Some(learned) = &moved.learned_certificate {
            replace_file(
                &places.learned_certificate_from_setup(),
                learned.as_bytes(),
                &key,
            )?;
        }
    }

    let activity = AccessRules::described_by(&format!(
        "{ADMINISTRATORS_AND_WINDOWS}(A;OICI;{CHANGE};;;{sid})(A;OICI;FRFX;;;BU)"
    ))?;

    create_folder(&places.activity(), &activity)
}

const UNPAIRED_TOKEN: &str = "fleetfrog-updater";

fn tell_updater_the_hub(places: &Places, sid: &str, pairing: &AgentConfig) -> Result<()> {
    let without_the_key = AgentConfig {
        token: UNPAIRED_TOKEN.into(),
        ..pairing.clone()
    };
    let access =
        AccessRules::described_by(&format!("O:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;{sid})"))?;

    replace_file(
        &places.hub(),
        pairing_file(&without_the_key).as_bytes(),
        &access,
    )
}

fn stop_existing(
    manager: &ServiceManager,
    definition: &Definition,
) -> std::result::Result<Option<Service>, SetupStopped> {
    match manager.open_service(definition.name, ServiceAccess::ALL_ACCESS) {
        Ok(service) => {
            stop(&service).during(Step::Stop)?;
            Ok(Some(service))
        }
        Err(error) if is_missing(&error) => Ok(None),
        Err(error) => Err(error).during(Step::Service),
    }
}

fn forget_updates(places: &Places) -> Result<()> {
    for replaced in replaced_programs(places)? {
        remove_program(&replaced)?;
    }

    for leftover in [places.previous_program(), places.update_failure()] {
        once_unlocked(|| unless_missing(std::fs::remove_file(&leftover)))?;
    }

    Ok(())
}

pub fn finish_install(settings: &str) -> std::result::Result<(), SetupStopped> {
    let places = Places::find().during(Step::Folder)?;
    let folder = places.folder();

    if is_link(&folder) {
        return Err(Step::Link.stopped(Error::other("a link")));
    }

    let moved = load_pairing(&format!(r"{settings}\agent.json"))
        .map_err(|error| Step::Pairing.stopped(Error::other(error.message)))?
        .map(|pairing| Moved {
            learned_certificate: pairing
                .certificate_pem
                .as_deref()
                .and_then(|pinned| post_quantum::copy_for_service(settings, pinned)),
            pairing,
        });
    let program = std::env::current_exe()
        .and_then(std::fs::read)
        .during(Step::Program)?;
    let manager = ServiceManager::local_computer(
        None::<&str>,
        ServiceManagerAccess::CONNECT | ServiceManagerAccess::CREATE_SERVICE,
    )
    .during(Step::Service)?;
    let updater = stop_existing(&manager, &UPDATER)?;
    let agent = stop_existing(&manager, &AGENT)?;

    if agent.is_none() {
        if moved.is_none() {
            return Err(Step::NotPaired.stopped(Error::other("not paired")));
        }

        for leftover in [places.settings(), places.activity()] {
            unless_missing(std::fs::remove_dir_all(leftover)).during(Step::Folder)?;
        }
    }

    let pairing = match &moved {
        Some(moved) => moved.pairing.clone(),
        None => load_pairing(&places.pairing())
            .map_err(|error| Step::Pairing.stopped(Error::other(error.message)))?
            .ok_or_else(|| Step::NotPaired.stopped(Error::other("not paired")))?,
    };
    let updater = UPDATER
        .define(&manager, updater, &places.program())
        .during(Step::Service)?;
    let agent = AGENT
        .define(&manager, agent, &places.program())
        .during(Step::Service)?;
    let updater_sid = UPDATER.sid().during(Step::Service)?;
    let agent_sid = AGENT.sid().during(Step::Service)?;

    also_allow(&agent, SEE_START_AND_STOP, &updater_sid).during(Step::Service)?;
    also_allow(&updater, START, &agent_sid).during(Step::Service)?;

    let programs = AccessRules::described_by(&format!(
        "{ADMINISTRATORS_AND_WINDOWS}(A;OICI;FRFX;;;BU)(A;OICI;{CHANGE};;;{updater_sid})"
    ))
    .during(Step::Folder)?;

    create_folder(&folder, &programs).during(Step::Folder)?;
    protect_folder(&folder, &programs).during(Step::Folder)?;
    save_program(&program, &places.program(), &updater_sid).during(Step::Program)?;
    forget_updates(&places).during(Step::Program)?;
    save_key(&places, &agent_sid, moved.as_ref())
        .and_then(|()| tell_updater_the_hub(&places, &updater_sid, &pairing))
        .during(Step::Key)?;
    start(&agent).during(Step::Start)?;

    install_tray(&places, &updater_sid).during(Step::Tray)
}

fn remove_files(places: &Places) -> Result<()> {
    let folder = places.folder();

    if is_link(&folder) {
        return std::fs::remove_dir(&folder);
    }

    unless_missing(std::fs::remove_dir_all(places.settings()))?;
    unless_missing(std::fs::remove_dir_all(places.activity()))?;
    forget_updates(places)?;
    remove_program(&places.program())?;
    remove_tray(&places.tray())?;

    for file in [
        places.hub(),
        places.update_log(),
        places.rotated_update_log(),
    ] {
        unless_missing(std::fs::remove_file(file))?;
    }

    unless_missing(std::fs::remove_dir(&folder)).or_else(|_| delete_at_restart(&folder))
}

pub fn finish_uninstall() -> std::result::Result<(), SetupStopped> {
    let places = Places::find().during(Step::Folder)?;
    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
        .during(Step::Service)?;

    for definition in [UPDATER, AGENT] {
        if let Some(service) = stop_existing(&manager, &definition)? {
            service.delete().during(Step::Service)?;
        }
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
