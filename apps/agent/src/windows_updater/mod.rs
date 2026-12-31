mod failure;
mod swap;
mod trial;

pub use failure::UpdateFailure;

use std::ffi::OsString;
use std::process::{ExitCode, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

use windows_service::define_windows_service;
use windows_service::service::{Service, ServiceAccess, ServiceState};
use windows_service::service_dispatcher;
use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

use crate::config::{AgentConfig, load_pairing};
use crate::update::{TargetError, newer_release_asset, released_file, target_version};
use crate::version::AGENT_VERSION;
use crate::windows_clock::awake_for;
use crate::windows_service::services::{UPDATER, start, stop, stop_or_end};
use crate::windows_service::{
    NAME, Places, RunningService, SAVE_TRAY, ServiceStatus, is_connected_steadily,
    is_recorded_disconnected, log_to, read_status, replaced_programs, write_through,
};
use crate::{log, report_failure, runtime};
use trial::{Seen, Trial, Verdict};

const BETWEEN_CHECKS: Duration = Duration::from_secs(5);
const LONGEST_ANSWER: Duration = Duration::from_secs(20);
const LONGEST_RUN: Duration = Duration::from_secs(60);

static UPDATING: OnceLock<Places> = OnceLock::new();

pub fn updating() -> Option<&'static Places> {
    UPDATING.get()
}

fn open_service(name: &str, access: ServiceAccess) -> windows_service::Result<Service> {
    ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)?
        .open_service(name, access)
}

pub fn is_installed() -> bool {
    open_service(UPDATER.name, ServiceAccess::START).is_ok()
}

pub fn ask_for(version: &str) -> Result<(), String> {
    open_service(UPDATER.name, ServiceAccess::START)
        .and_then(|updater| updater.start(&[version]))
        .map_err(|error| format!("Could not start the FleetFrog updater: {}.", reason(error)))
}

fn reason(error: windows_service::Error) -> String {
    match error {
        windows_service::Error::Winapi(error) => error.to_string(),
        error => error.to_string(),
    }
}

async fn run_program(program: &str, arguments: &[&str]) -> Result<String, String> {
    #[expect(
        clippy::disallowed_methods,
        reason = "this starts the program with CREATE_NO_WINDOW"
    )]
    let running = tokio::process::Command::new(program)
        .args(arguments)
        .stdin(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .kill_on_drop(true)
        .output();
    let finished = tokio::time::timeout(LONGEST_RUN, running)
        .await
        .map_err(|_| "it didn't finish".to_string())?
        .map_err(|error| error.to_string())?;

    if finished.status.success() {
        Ok(String::from_utf8_lossy(&finished.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&finished.stderr).trim().to_string())
    }
}

async fn hub_answers(hub: &AgentConfig) -> bool {
    matches!(
        tokio::time::timeout(LONGEST_ANSWER, target_version(hub)).await,
        Ok(Err(TargetError::MachineRemoved))
    )
}

async fn download(places: &Places, version: &str) -> Result<(), String> {
    let program = released_file(version, newer_release_asset(version)?).await?;

    write_through(&places.new_program(), &program)
        .map_err(|error| format!("Could not save the new agent: {error}."))?;

    let reported = run_program(&places.new_program(), &["--version"])
        .await
        .map_err(|error| format!("The downloaded agent doesn't run on this computer: {error}."))?;

    if reported == version {
        Ok(())
    } else {
        Err(format!(
            "The downloaded agent reports version {reported}, not {version}, so it wasn't installed."
        ))
    }
}

async fn check_connection(places: &Places) -> Result<AgentConfig, String> {
    let hub = load_pairing(&places.hub())
        .ok()
        .flatten()
        .ok_or("The updater couldn't read the hub's address. Run agent install again.")?;

    if !matches!(read_status(places), Ok(ServiceStatus::Connected)) {
        return Err("The agent wasn't connected to the hub, so the update didn't start.".into());
    }

    if !hub_answers(&hub).await {
        return Err("The updater couldn't reach the hub, so the update didn't start.".into());
    }

    Ok(hub)
}

async fn look_at_agent(
    places: &Places,
    agent: &Service,
    process: Option<u32>,
    hub: &AgentConfig,
) -> Seen {
    let still_runs = agent.query_status().is_ok_and(|status| {
        status.current_state == ServiceState::Running && status.process_id == process
    });

    if !still_runs {
        Seen::Stopped
    } else if is_connected_steadily(places) {
        Seen::Steady
    } else if hub_answers(hub).await {
        Seen::NotYetSteady
    } else {
        Seen::NoHub
    }
}

async fn try_out(places: &Places, agent: &Service, hub: &AgentConfig) -> Verdict {
    let Ok(started) = start(agent).and_then(|()| agent.query_status()) else {
        return Verdict::PutBackStopped;
    };
    let mut trial = Trial::default();

    loop {
        let seen = look_at_agent(places, agent, started.process_id, hub).await;

        if let Some(verdict) = trial.observe(seen, awake_for()) {
            return verdict;
        }

        tokio::time::sleep(BETWEEN_CHECKS).await;
    }
}

fn put_back(places: &Places, agent: &Service) -> Result<(), String> {
    swap::put_back(places).map_err(|error| error.to_string())?;
    stop_or_end(agent).map_err(|error| {
        format!(
            "the new agent is still running, because Windows couldn't stop it: {}",
            reason(error)
        )
    })
}

fn stop_connected(places: &Places, agent: &Service) -> Result<(), String> {
    stop(agent).map_err(reason)?;

    if is_recorded_disconnected(places) {
        Ok(())
    } else {
        Err("it couldn't record that it had disconnected".into())
    }
}

fn start_again(agent: &Service) {
    if let Err(error) = start(agent) {
        log::error("Could not start the agent again", reason(error));
    }
}

async fn update(places: &Places, version: &str) -> Result<(), UpdateFailure> {
    let kept = |message: String| UpdateFailure::new(version, message, false);

    download(places, version).await.map_err(kept)?;

    let hub = check_connection(places).await.map_err(kept)?;
    let agent = open_service(
        NAME,
        ServiceAccess::QUERY_STATUS | ServiceAccess::START | ServiceAccess::STOP,
    )
    .map_err(|error| {
        kept(format!(
            "Could not open the agent's service: {}.",
            reason(error)
        ))
    })?;

    if let Err(message) = stop_connected(places, &agent)
        .and_then(|()| swap::install_new(places).map_err(|error| error.to_string()))
    {
        start_again(&agent);
        return Err(kept(format!("Could not replace the agent: {message}.")));
    }

    log::info(&format!("Trying {version}"));

    let why = match try_out(places, &agent, &hub).await {
        Verdict::Keep => {
            return swap::keep_new(places).map_err(|error| {
                UpdateFailure::new(
                    version,
                    format!("Could not finish the update: {error}."),
                    false,
                )
            });
        }
        Verdict::PutBackStopped => "The new agent stopped unexpectedly.",
        Verdict::PutBackNeverSteady => "The new agent didn't stay connected for two minutes.",
    };
    let failure = match put_back(places, &agent) {
        Ok(()) => UpdateFailure::new(
            version,
            format!("{why} Went back to {AGENT_VERSION}."),
            true,
        ),
        Err(error) => kept(format!(
            "{why} Could not go back to {AGENT_VERSION}: {error}."
        )),
    };

    save(places, &failure);
    start_again(&agent);
    Err(failure)
}

fn save(places: &Places, failure: &UpdateFailure) {
    if let Err(error) = failure.save(places) {
        log::warning("Could not save why the update failed", error);
    }
}

fn undo_interrupted_update(places: &Places) {
    log::warning_only("The last update was interrupted, so the previous version goes back");

    let agent = match open_service(
        NAME,
        ServiceAccess::QUERY_STATUS | ServiceAccess::START | ServiceAccess::STOP,
    ) {
        Ok(agent) => agent,
        Err(error) => return log::error("Could not open the agent's service", reason(error)),
    };

    match put_back(places, &agent) {
        Ok(()) => log::info("The previous version is back"),
        Err(error) => log::error("Could not put the previous version back", error),
    }

    start_again(&agent);
}

async fn attend(places: &Places, version: Option<&str>) {
    match swap::was_interrupted(places) {
        Ok(false) => {}
        Ok(true) => return undo_interrupted_update(places),
        Err(error) => {
            return log::error("Could not look for an interrupted update", error);
        }
    }

    for replaced in replaced_programs(places).unwrap_or_default() {
        let _ = std::fs::remove_file(replaced);
    }

    let Some(version) = version else {
        return;
    };

    log::info(&format!("Updating {AGENT_VERSION} to {version}"));

    match update(places, version).await {
        Ok(()) => {
            log::info(&format!("Updated to {version}"));

            if let Err(error) = run_program(&places.program(), &["agent", SAVE_TRAY]).await {
                log::warning("Could not update the frog in the taskbar", error);
            }
        }
        Err(failure) => {
            log::warning("The update failed", &failure.message);

            if !failure.rolled_back {
                save(places, &failure);
            }
        }
    }
}

define_windows_service!(service_entry, serve);

fn serve(arguments: Vec<OsString>) {
    let Ok(places) = Places::find() else {
        return;
    };
    let places = UPDATING.get_or_init(|| places);

    log_to(places.update_log());
    std::panic::set_hook(Box::new(|panic| {
        log::error("The updater stopped unexpectedly", panic);
    }));

    let service = match RunningService::start(UPDATER.name) {
        Ok(service) => service,
        Err(error) => return log::error("Could not answer Windows as a service", error),
    };
    let version = arguments.get(1).and_then(|version| version.to_str());

    if runtime()
        .block_on(service.stopping.unless_cancelled(attend(places, version)))
        .is_none()
    {
        log::info("Windows stopped the updater");
    }

    service.stopped();
}

pub fn run() -> ExitCode {
    match service_dispatcher::start(UPDATER.name, service_entry) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => report_failure(
            "Windows starts this command itself. Set it up with `.\\fleetfrog.exe agent install`.",
        ),
    }
}
