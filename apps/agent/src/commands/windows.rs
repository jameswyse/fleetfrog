use std::io::{Error, ErrorKind};
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS};
use windows_sys::Win32::System::LibraryLoader::{
    LOAD_LIBRARY_SEARCH_SYSTEM32, SetDefaultDllDirectories,
};
use windows_sys::Win32::System::Threading::CreateMutexW;

use crate::cancel::Cancel;
use crate::connection::{AgentStopped, run_agent};
use crate::features::Recovery;
use crate::hub::post_quantum;
use crate::pairing::browser::Hub;
use crate::pairing::{PairError, PairingInvite, check_invite, decode_pairing_string, redeem};
use crate::windows_service::{
    self, Places, ServiceStatus, SetupStopped, Step, is_approved, read_status, show_tray,
};
use crate::windows_text::wide;
use crate::{
    config, instance, log, report_failure, runtime, usage_error, version, windows_updater,
};

const NOT_PAIRED: &str = r"This computer isn't paired yet. Run `.\fleetfrog.exe agent install <hub-address>` with the address you open FleetFrog at, such as https://hub.example.com.";

const ONE_HUB: &str =
    "Add your hub's address or the pairing string from the dashboard, and nothing else.";

const LONGEST_FIRST_CONNECTION: Duration = Duration::from_secs(30);

const HELP: &str = r"The FleetFrog agent for Windows is an experiment. It reports this computer's details and its processor, memory and disk use.

Commands
  fleetfrog agent install [hub]  Pair this computer, then keep the agent running in the background
  fleetfrog agent status         Show whether it's running and where its log is
  fleetfrog agent uninstall      Stop the agent and remove it from this computer
  fleetfrog --version            Show the version

The hub is the address you open FleetFrog at, such as https://hub.example.com, which asks you to
approve this computer in your browser. It can also be a pairing string from the dashboard.

To try it without installing it
  fleetfrog agent pair <hub>     Pair this computer with a hub
  fleetfrog agent run            Stay connected until you press Ctrl+C

Options for install and pair
  --insecure  Pair without TLS. Use it only on a network path that's already encrypted, such as Tailscale.";

struct PairingArguments<'a> {
    hub: Option<&'a str>,
    insecure: bool,
}

fn read_pairing_arguments(arguments: &[String]) -> Result<PairingArguments<'_>, ExitCode> {
    let (options, values): (Vec<&String>, Vec<&String>) = arguments
        .iter()
        .partition(|argument| argument.starts_with('-'));

    if options.iter().any(|option| *option != "--insecure") {
        return Err(usage_error("Unknown option."));
    }

    if values.len() > 1 {
        return Err(usage_error(ONE_HUB));
    }

    Ok(PairingArguments {
        hub: values.first().map(|value| value.as_str()),
        insecure: !options.is_empty(),
    })
}

fn pair(arguments: &[String]) -> ExitCode {
    let arguments = match read_pairing_arguments(arguments) {
        Ok(arguments) => arguments,
        Err(code) => return code,
    };
    let Some(hub) = arguments.hub else {
        return usage_error(ONE_HUB);
    };
    let _claim = match claim_this_computer() {
        Ok(claim) => claim,
        Err(message) => return report_failure(&message),
    };

    match save_pairing(hub, arguments.insecure) {
        Ok(machine_id) => {
            println!(
                "Paired as machine {machine_id}. Credentials saved to {}.\nRun `.\\fleetfrog.exe agent install` to keep the agent running in the background, or `.\\fleetfrog.exe agent run` to try it in this window.",
                config::config_path()
            );
            ExitCode::SUCCESS
        }
        Err(message) => report_failure(&message),
    }
}

async fn invited_by(hub: &str, insecure: bool) -> Result<PairingInvite, String> {
    if !hub.contains("://") {
        return decode_pairing_string(hub).ok_or_else(|| {
            "That is not a FleetFrog pairing string. Copy only the word that starts with ffp1_ from the command in the dashboard, or give the hub's address, such as https://hub.example.com."
                .into()
        });
    }

    let approved = async { Hub::check(hub, insecure).await?.approve().await };

    approved.await.map_err(|error| error.describe(hub))
}

fn save_pairing(hub: &str, insecure: bool) -> Result<String, String> {
    let invite = runtime().block_on(invited_by(hub, insecure))?;
    let agent_url = invite.agent_url.clone();
    let paired = runtime()
        .block_on(async {
            let checked = check_invite(invite, insecure).await?;

            redeem(checked, crate::machine::read_machine_info().await, |_| {
                Vec::new()
            })
            .await
            .map(|(config, _)| config)
        })
        .and_then(|paired| {
            config::save_agent_config(&paired).map_err(PairError::ConfigUnavailable)?;
            Ok(paired.machine_id)
        });

    paired.map_err(|error| match error {
        PairError::HubRefused => format!(
            "{} It may be too old to know about Windows. Update the hub, get a new pairing code and try again.",
            error.describe(&agent_url)
        ),
        error => error.describe(&agent_url),
    })
}

fn describe(stopped: &SetupStopped) -> String {
    let SetupStopped { step, error } = stopped;
    let folder =
        Places::find().map_or_else(|_| "The program folder".into(), |places| places.folder());
    let failed = |action: &str| format!("Could not {action}: {error}");

    match step {
        Some(Step::Declined) => "Windows didn't get your approval.".into(),
        Some(Step::Link) => {
            format!("{folder} is a link to somewhere else. Remove the link first.")
        }
        Some(Step::NotPaired) => NOT_PAIRED.into(),
        Some(Step::Approval) => failed("ask Windows for approval"),
        Some(Step::Folder) => failed(&format!("prepare {folder}")),
        Some(Step::Pairing) => failed("read the saved pairing"),
        Some(Step::Stop) => failed("stop the agent"),
        Some(Step::Service) => failed("change the Windows service"),
        Some(Step::Program) => failed(&format!("copy the program to {folder}")),
        Some(Step::Key) => failed("save this computer's key"),
        Some(Step::Start) => failed("start the agent"),
        Some(Step::Remove) => failed(&format!("remove everything from {folder}")),
        Some(Step::Tray) => failed("change the frog in the taskbar"),
        None => format!("Setup stopped unexpectedly: {error}"),
    }
}

fn wait_for_first_connection(places: &Places) -> ServiceStatus {
    let deadline = Instant::now() + LONGEST_FIRST_CONNECTION;

    loop {
        match read_status(places) {
            Ok(status @ (ServiceStatus::Connected | ServiceStatus::Stopped)) => return status,
            _ if Instant::now() > deadline => return ServiceStatus::Disconnected,
            _ => std::thread::sleep(Duration::from_millis(250)),
        }
    }
}

fn moved_pairing() -> String {
    format!("{}.moved", config::config_path())
}

fn delete_moved_pairing() {
    let path = moved_pairing();

    match std::fs::remove_file(&path) {
        Ok(()) => {
            let _ = std::fs::remove_dir(config::config_directory());
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => println!(
            "Could not delete the old copy of this computer's key at {path}: {error}. Delete it yourself."
        ),
    }
}

fn install(arguments: &[String]) -> ExitCode {
    let arguments = match read_pairing_arguments(arguments) {
        Ok(arguments) => arguments,
        Err(code) => return code,
    };

    if instance::current().is_some() {
        return report_failure(&format!(
            "Only one agent can run in the background on Windows. Clear {} and try again.",
            instance::VARIABLE
        ));
    }

    let _claim = match claim_this_computer() {
        Ok(claim) => claim,
        Err(message) => return report_failure(&message),
    };

    if let Some(hub) = arguments.hub {
        match save_pairing(hub, arguments.insecure) {
            Ok(machine_id) => println!("Paired as machine {machine_id}."),
            Err(message) => return report_failure(&message),
        }
    }

    let places = match Places::find() {
        Ok(places) => places,
        Err(error) => return report_failure(&format!("Could not find Program Files: {error}")),
    };
    let pairing = match config::load_agent_config() {
        Ok(pairing) => pairing,
        Err(error) => {
            return report_failure(&format!("Could not read {}: {}", error.path, error.message));
        }
    };

    match &pairing {
        Some(pairing) => {
            if let Err(error) = config::save_agent_config(pairing) {
                return report_failure(&format!(
                    "Could not prepare {}: {}",
                    error.path, error.message
                ));
            }
        }
        None if matches!(read_status(&places), Ok(ServiceStatus::NotInstalled)) => {
            return report_failure(NOT_PAIRED);
        }
        None => {}
    }

    if !is_approved() {
        println!("Windows will ask you to approve the setup.");
    }

    let settings = match std::path::absolute(config::config_directory()) {
        Ok(settings) => settings.to_string_lossy().into_owned(),
        Err(error) => return report_failure(&format!("Could not find your settings: {error}")),
    };

    match windows_service::install(&settings) {
        Ok(()) => show_tray(&places),
        Err(stopped) if stopped.step == Some(Step::Tray) => println!(
            "{}. The agent works without it. To try again, run `.\\fleetfrog.exe agent install`.",
            describe(&stopped)
        ),
        Err(stopped) => {
            return report_failure(&format!(
                "{}\nTo try again, run `.\\fleetfrog.exe agent install`.",
                describe(&stopped)
            ));
        }
    }

    if pairing.is_some() {
        match std::fs::rename(config::config_path(), moved_pairing()) {
            Ok(()) => {
                let _ = post_quantum::forget(&config::config_directory());
            }
            Err(error) => println!(
                "Could not put away the old copy of this computer's key at {}: {error}. Delete it yourself.",
                config::config_path()
            ),
        }
    }

    match wait_for_first_connection(&places) {
        ServiceStatus::Connected => {
            println!(
                "FleetFrog is running and connected to the hub. It starts with this computer, so you can close this window."
            );
            delete_moved_pairing();
            ExitCode::SUCCESS
        }
        ServiceStatus::Stopped => report_failure(&format!(
            "The agent stopped. Its log says why: {}\nIf this computer was removed from the hub, add it again in the dashboard and run `.\\fleetfrog.exe agent install <pairing-string>`.",
            places.log()
        )),
        ServiceStatus::Disconnected | ServiceStatus::NotInstalled => {
            println!(
                "FleetFrog is running, but it hasn't reached the hub yet. It keeps trying. Check it with `.\\fleetfrog.exe agent status`, or read its log at {}.",
                places.log()
            );
            ExitCode::SUCCESS
        }
    }
}

fn uninstall() -> ExitCode {
    if !is_approved() {
        println!("Windows will ask you to approve this.");
    }

    let removed = windows_service::uninstall();
    let only_the_tray_failed = matches!(&removed, Err(stopped) if stopped.step == Some(Step::Tray));

    if removed.is_ok() || only_the_tray_failed {
        delete_moved_pairing();
    }

    match removed {
        Ok(()) => {
            println!(
                "Removed FleetFrog from this computer. The machine stays in the dashboard until you remove it there."
            );
            ExitCode::SUCCESS
        }
        Err(stopped) => report_failure(&describe(&stopped)),
    }
}

fn status() -> ExitCode {
    let places = match Places::find() {
        Ok(places) => places,
        Err(error) => return report_failure(&format!("Could not find Program Files: {error}")),
    };
    let shown = match read_status(&places) {
        Ok(ServiceStatus::NotInstalled) => {
            println!("FleetFrog isn't set up to run in the background on this computer.");
            return ExitCode::SUCCESS;
        }
        Ok(ServiceStatus::Connected) => {
            delete_moved_pairing();
            "FleetFrog is running and connected to the hub."
        }
        Ok(ServiceStatus::Disconnected) => {
            "FleetFrog is running, but it isn't connected to the hub."
        }
        Ok(ServiceStatus::Stopped) => "FleetFrog is stopped.",
        Err(error) => return report_failure(&format!("Could not ask Windows: {error}")),
    };

    println!("{shown}\nLog: {}", places.log());
    ExitCode::SUCCESS
}

fn finish(result: Result<(), SetupStopped>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(stopped) => std::process::exit(stopped.exit_code()),
    }
}

async fn asked_to_stop() -> std::io::Result<()> {
    use tokio::signal::windows::{ctrl_break, ctrl_c, ctrl_close, ctrl_logoff, ctrl_shutdown};

    let (mut interrupt, mut pause, mut close, mut logoff, mut shutdown) = (
        ctrl_c()?,
        ctrl_break()?,
        ctrl_close()?,
        ctrl_logoff()?,
        ctrl_shutdown()?,
    );

    tokio::select! {
        _ = interrupt.recv() => {}
        _ = pause.recv() => {}
        _ = close.recv() => {}
        _ = logoff.recv() => {}
        _ = shutdown.recv() => {}
    }

    Ok(())
}

fn claim_this_computer() -> Result<Option<OwnedHandle>, String> {
    if instance::current().is_some() {
        return Ok(None);
    }

    let claimed = unsafe {
        CreateMutexW(
            std::ptr::null(),
            0,
            wide(r"Global\FleetFrogAgentInWindow").as_ptr(),
        )
    };
    let error = Error::last_os_error();

    if !claimed.is_null() && error.raw_os_error() != Some(ERROR_ALREADY_EXISTS as i32) {
        return Ok(Some(unsafe { OwnedHandle::from_raw_handle(claimed) }));
    }

    if !claimed.is_null() {
        unsafe { CloseHandle(claimed) };
    }

    Err(
        "FleetFrog is already running in another window. Press Ctrl+C there, then try again."
            .into(),
    )
}

fn claim_window() -> Result<Option<OwnedHandle>, String> {
    let installed = instance::current().is_none()
        && Places::find()
            .ok()
            .and_then(|places| read_status(&places).ok())
            .is_some_and(|status| status != ServiceStatus::NotInstalled);

    if installed {
        return Err(
            "FleetFrog already runs in the background on this computer. See `.\\fleetfrog.exe agent status`."
                .into(),
        );
    }

    claim_this_computer()
}

fn run() -> ExitCode {
    let _claim = match claim_window() {
        Ok(claim) => claim,
        Err(message) => return report_failure(&message),
    };
    let stopped = runtime().block_on(async {
        let stopping = Cancel::new();
        let stop = stopping.clone();

        tokio::spawn(async move {
            match asked_to_stop().await {
                Ok(()) => stop.cancel(),
                Err(error) => log::warning("Could not listen for Ctrl+C", error),
            }
        });
        run_agent(stopping, Arc::new(Recovery)).await
    });

    match stopped {
        AgentStopped::Stopped => ExitCode::SUCCESS,
        AgentStopped::NotPaired => report_failure(NOT_PAIRED),
        AgentStopped::MachineRemoved => {
            report_failure("This computer was removed from the hub. Pair it again to reconnect.")
        }
        AgentStopped::PairingChanged => {
            report_failure("This computer was paired again. Run this command again to connect.")
        }
        AgentStopped::ConfigUnavailable(error) => report_failure(&format!(
            "Could not read the pairing from {}: {}",
            error.path, error.message
        )),
        AgentStopped::Updated { executable } => match executable {},
    }
}

fn load_only_windows_own_libraries() {
    unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32) };
}

pub fn main() -> ExitCode {
    load_only_windows_own_libraries();

    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = arguments.iter().map(String::as_str).collect();

    if words.is_empty() || words.contains(&"--help") || words.contains(&"-h") {
        println!("{HELP}");
        return ExitCode::SUCCESS;
    }

    if instance::current().is_some_and(|name| !instance::is_valid(&name)) {
        return report_failure(&format!(
            "{} can only use lowercase letters, digits and single hyphens, such as dev.",
            instance::VARIABLE
        ));
    }

    match words[..] {
        ["--version" | "-v"] => {
            println!("{}", version::agent_build());
            ExitCode::SUCCESS
        }
        ["agent", "run"] => run(),
        ["agent", "install", ..] => install(&arguments[2..]),
        ["agent", "uninstall"] => uninstall(),
        ["agent"] | ["agent", "status"] => status(),
        ["agent", "service"] => windows_service::run(),
        ["agent", "updater"] => windows_updater::run(),
        ["agent", windows_service::SAVE_TRAY] => match windows_service::save_tray() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => report_failure(&error.to_string()),
        },
        ["agent", windows_service::FINISH_INSTALL, settings] => {
            finish(windows_service::finish_install(settings))
        }
        ["agent", windows_service::FINISH_UNINSTALL] => finish(windows_service::finish_uninstall()),
        ["agent", "pair", ..] => pair(&arguments[2..]),
        _ => usage_error("This experimental Windows agent has only a few commands."),
    }
}
