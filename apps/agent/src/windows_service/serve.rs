use std::ffi::OsString;
use std::io::Write;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use windows_service::define_windows_service;
use windows_service::service::{
    ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{
    ServiceControlHandlerResult, ServiceStatusHandle, register,
};
use windows_service::service_dispatcher;

use super::status::{CONNECTED, DISCONNECTED};
use super::{NAME, Places};
use crate::cancel::Cancel;
use crate::connection::{AgentStopped, run_agent};
use crate::features::Recovery;
use crate::{log, report_failure, runtime};

const LONGEST_STOP: Duration = Duration::from_secs(20);
const ROTATE_LOG_AT_BYTES: u64 = 1024 * 1024;

static SERVING: OnceLock<Places> = OnceLock::new();
static WAS_CONNECTED: AtomicBool = AtomicBool::new(false);

pub fn serving() -> Option<&'static Places> {
    SERVING.get()
}

pub fn write_log(line: &str) -> bool {
    let Some(places) = serving() else {
        return false;
    };
    let path = places.log();

    if std::fs::metadata(&path).is_ok_and(|log| log.len() >= ROTATE_LOG_AT_BYTES) {
        let _ = std::fs::rename(&path, format!("{path}.1"));
    }

    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut log| log.write_all(format!("{line}\r\n").as_bytes()));

    true
}

fn save_connection(places: &Places, connected: bool) {
    let word = if connected { CONNECTED } else { DISCONNECTED };

    if let Err(error) = std::fs::write(places.connection(), word) {
        log::warning("Could not save whether the hub is connected", error);
    }
}

pub fn record_connected(connected: bool) {
    if let Some(places) = serving()
        && WAS_CONNECTED.swap(connected, Ordering::Relaxed) != connected
    {
        save_connection(places, connected);
    }
}

fn status(state: ServiceState) -> ServiceStatus {
    ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: state,
        controls_accepted: if state == ServiceState::Running {
            ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN
        } else {
            ServiceControlAccept::empty()
        },
        exit_code: ServiceExitCode::NO_ERROR,
        checkpoint: 0,
        wait_hint: if state == ServiceState::StopPending {
            LONGEST_STOP
        } else {
            Duration::ZERO
        },
        process_id: None,
    }
}

fn let_windows_restart_it() -> ! {
    std::process::exit(1)
}

define_windows_service!(service_entry, serve);

fn serve(_arguments: Vec<OsString>) {
    let Ok(places) = Places::find() else {
        let_windows_restart_it();
    };
    let places = SERVING.get_or_init(|| places);

    std::panic::set_hook(Box::new(|panic| {
        log::error("The agent stopped unexpectedly", panic);
    }));
    save_connection(places, false);

    let stopping = Cancel::new();
    let handle = Arc::new(OnceLock::<ServiceStatusHandle>::new());
    let registered = register(NAME, {
        let (stopping, handle) = (stopping.clone(), handle.clone());

        move |control| match control {
            ServiceControl::Stop | ServiceControl::Shutdown => {
                if let Some(handle) = handle.get() {
                    let _ = handle.set_service_status(status(ServiceState::StopPending));
                }

                stopping.cancel();
                ServiceControlHandlerResult::NoError
            }
            ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
            _ => ServiceControlHandlerResult::NotImplemented,
        }
    });
    let handle = match registered {
        Ok(registered) => *handle.get_or_init(|| registered),
        Err(error) => {
            log::error("Could not answer Windows as a service", error);
            let_windows_restart_it();
        }
    };

    let _ = handle.set_service_status(status(ServiceState::Running));

    let stopped = runtime().block_on(run_agent(stopping, Arc::new(Recovery)));

    record_connected(false);

    match stopped {
        AgentStopped::Stopped => log::info("Stopped"),
        AgentStopped::NotPaired => {
            log::warning_only("This computer isn't paired. Pair it with agent install.");
        }
        AgentStopped::MachineRemoved => log::warning_only(
            "This computer was removed from the hub. Pair it again with agent install.",
        ),
        AgentStopped::PairingChanged => {
            log::info("The pairing changed");
            let_windows_restart_it();
        }
        AgentStopped::ConfigUnavailable(error) => {
            log::error(&format!("Could not read {}", error.path), error.message);
            let_windows_restart_it();
        }
        AgentStopped::Updated { executable } => match executable {},
    }

    let _ = handle.set_service_status(status(ServiceState::Stopped));
}

pub fn run() -> ExitCode {
    match service_dispatcher::start(NAME, service_entry) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => report_failure(
            "Windows starts this command itself. Set it up with `.\\fleetfrog.exe agent install`.",
        ),
    }
}
