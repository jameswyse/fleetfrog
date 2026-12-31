use std::ffi::OsString;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use windows_service::define_windows_service;
use windows_service::service_dispatcher;

use super::status::{CONNECTED, DISCONNECTED};
use super::{NAME, Places, RunningService, log_to};
use crate::connection::{AgentStopped, run_agent};
use crate::features::Recovery;
use crate::{log, report_failure, runtime};

static SERVING: OnceLock<Places> = OnceLock::new();
static WAS_CONNECTED: AtomicBool = AtomicBool::new(false);

pub fn serving() -> Option<&'static Places> {
    SERVING.get()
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

fn let_windows_restart_it() -> ! {
    std::process::exit(1)
}

define_windows_service!(service_entry, serve);

fn serve(_arguments: Vec<OsString>) {
    let Ok(places) = Places::find() else {
        let_windows_restart_it();
    };
    let places = SERVING.get_or_init(|| places);

    log_to(places.log());

    std::panic::set_hook(Box::new(|panic| {
        log::error("The agent stopped unexpectedly", panic);
    }));
    save_connection(places, false);

    let service = match RunningService::start(NAME) {
        Ok(service) => service,
        Err(error) => {
            log::error("Could not answer Windows as a service", error);
            let_windows_restart_it();
        }
    };
    let stopped = runtime().block_on(run_agent(service.stopping.clone(), Arc::new(Recovery)));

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

    service.stopped();
}

pub fn run() -> ExitCode {
    match service_dispatcher::start(NAME, service_entry) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => report_failure(
            "Windows starts this command itself. Set it up with `.\\fleetfrog.exe agent install`.",
        ),
    }
}
