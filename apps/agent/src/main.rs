mod actions;
mod agent;
#[cfg(target_os = "macos")]
mod apple_sensors;
mod audit;
mod checkout_disks;
mod client;
mod coding_agents;
mod config;
mod cpu_temperature;
mod cpu_usage;
mod discovery;
mod disk_use;
mod disks;
mod files;
mod folders;
mod git;
mod github;
mod history;
mod http;
mod hub;
mod inspect;
mod installed_programs;
mod instance;
mod limits;
mod live_usage;
#[cfg(test)]
mod local_files_tests;
mod log;
#[cfg(target_os = "macos")]
mod mach_host;
mod machine;
mod memory_usage;
mod network_usage;
mod output;
mod pairing;
mod paths;
mod private_folders;
mod process;
mod processor;
mod protocol;
#[cfg(test)]
mod repository_tests;
mod scan_pace;
mod scanner;
mod service;
mod silent_drives;
#[cfg(target_os = "macos")]
mod startup_volume;
mod store;
mod t3_code;
mod tailscale;
#[cfg(test)]
mod test_support;
mod time;
mod update;

use std::io::{IsTerminal, Write};
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use protocol::Tier;
use serde_json::json;

fn random_suffix() -> String {
    use aws_lc_rs::rand::SecureRandom;

    let mut bytes = [0u8; 8];

    aws_lc_rs::rand::SystemRandom::new()
        .fill(&mut bytes)
        .expect("the system has randomness");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn sha256_hex(bytes: &[u8]) -> String {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, bytes)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Explains an expected failure on standard error and marks the process as failed.
fn report_failure(message: &str) -> ExitCode {
    eprintln!("{message}");
    ExitCode::FAILURE
}

fn usage_error(message: &str) -> ExitCode {
    eprintln!("{message}\nRun `fleetfrog --help` to see every command.");
    ExitCode::from(2)
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("the async runtime starts")
}

fn parse_tier(value: Option<&String>) -> Result<Tier, ExitCode> {
    match value {
        None => Err(usage_error(
            "Missing the tier: git, cleanup, update or sessions.",
        )),
        Some(value) => Tier::parse(value)
            .ok_or_else(|| usage_error("Unknown tier. Expected git, cleanup, update or sessions.")),
    }
}

const WRONG_ADDRESS: &str = "If agents should use another address, set FLEETFROG_AGENT_URL on the hub, then create a new pairing code.";

fn pair(arguments: &[String], json: bool) -> ExitCode {
    let mut pairing_string = None;
    let mut insecure = false;
    let mut allow = Vec::new();
    let mut rest = arguments.iter();

    while let Some(argument) = rest.next() {
        match argument.as_str() {
            "--insecure" if !insecure => insecure = true,
            "--allow" => match parse_tier(rest.next()) {
                Ok(tier) => allow.push(tier),
                Err(code) => return code,
            },
            flag if flag.starts_with("--allow=") => {
                match parse_tier(Some(&flag["--allow=".len()..].to_string())) {
                    Ok(tier) => allow.push(tier),
                    Err(code) => return code,
                }
            }
            flag if flag.starts_with('-') => {
                return usage_error("Unknown option.");
            }
            value if pairing_string.is_none() => pairing_string = Some(value.to_string()),
            _ => return usage_error("Unexpected argument."),
        }
    }

    let Some(pairing_string) = pairing_string else {
        return usage_error(
            "Missing the pairing string shown when pairing a machine in the dashboard.",
        );
    };

    let Some(invite) = pairing::decode_pairing_string(&pairing_string) else {
        return report_failure(
            "That is not a FleetFrog pairing string. Copy the command again from the dashboard.",
        );
    };
    let agent_url = invite.agent_url.clone();

    match runtime().block_on(pairing::pair_with_hub(invite, insecure)) {
        Ok(machine_id) => {
            if let Err(error) = config::change_policy(&allow, &[]) {
                return report_failure(&format!(
                    "Could not update the policy at {}: {}",
                    error.path, error.message
                ));
            }

            if json {
                println!("{}", json!({"machineId":machine_id,"paired":true}));
                return ExitCode::SUCCESS;
            }
            println!(
                "Paired as machine {machine_id}. Credentials saved to {}.\nRun `fleetfrog agent install` to keep the agent running, or `fleetfrog agent run` to try it in this terminal.",
                config::config_path()
            );
            ExitCode::SUCCESS
        }
        Err(pairing::PairError::Refused(message)) => report_failure(&message),
        Err(pairing::PairError::StorageUnavailable) => report_failure(
            "The hub couldn't access its data. Get a new pairing code and try again.",
        ),
        Err(pairing::PairError::InvalidPairingCode) => report_failure(
            "The hub rejected the pairing code. Codes work once and expire after 10 minutes. Create a new code in the dashboard and run its command.",
        ),
        Err(pairing::PairError::CertificateMismatch) => report_failure(&format!(
            "The certificate at {agent_url} does not match the pairing string, so nothing was sent.\n{WRONG_ADDRESS}"
        )),
        Err(pairing::PairError::ConfigUnavailable(error)) => report_failure(&format!(
            "Could not save the pairing to {}: {}",
            error.path, error.message
        )),
        Err(pairing::PairError::HubUnreachable(message)) => report_failure(&format!(
            "Could not reach the hub at {agent_url}: {message}\n{WRONG_ADDRESS}"
        )),
    }
}

const LONGEST_WAIT_FOR_LAST_READS: Duration = Duration::from_secs(1);

#[cfg(target_env = "gnu")]
fn share_memory_between_threads() {
    const MEMORY_POOLS: libc::c_int = 2;

    unsafe {
        libc::mallopt(libc::M_ARENA_MAX, MEMORY_POOLS);
    }
}

/// Being unpaired or removed are finished states rather than crashes, so `run` stops with a zero
/// exit code and the installed service does not restart it every few seconds. Stopping by signal
/// exits with 130 once running actions have finished.
fn run() -> ExitCode {
    #[cfg(target_env = "gnu")]
    share_memory_between_threads();

    let runtime = runtime();
    let stopped = runtime.block_on(async {
        let stopping = process::Cancel::new();
        let signals = {
            let stopping = stopping.clone();

            tokio::spawn(async move {
                use tokio::signal::unix::{SignalKind, signal};

                let (Ok(mut terminate), Ok(mut interrupt)) = (
                    signal(SignalKind::terminate()),
                    signal(SignalKind::interrupt()),
                ) else {
                    return;
                };

                tokio::select! {
                    _ = terminate.recv() => {}
                    _ = interrupt.recv() => {}
                }

                stopping.cancel();
            })
        };
        let stopped = agent::run_agent(stopping).await;

        signals.abort();
        stopped
    });

    runtime.shutdown_timeout(LONGEST_WAIT_FOR_LAST_READS);

    match stopped {
        agent::AgentStopped::NotPaired => {
            eprintln!(
                "This machine is not paired yet. Run `fleetfrog agent pair <pairing-string>` first."
            );
            ExitCode::SUCCESS
        }
        agent::AgentStopped::MachineRemoved => {
            eprintln!(
                "The hub no longer recognises this machine. Pair it again from the dashboard."
            );
            ExitCode::SUCCESS
        }
        agent::AgentStopped::ConfigUnavailable(error) => report_failure(&format!(
            "Could not read the pairing from {}: {}",
            error.path, error.message
        )),
        agent::AgentStopped::Stopped => ExitCode::from(130),
        agent::AgentStopped::Updated { executable } => restart(&executable),
    }
}

/// Becomes the updated agent at `executable`, keeping this process's id and environment, so the
/// service manager sees its service carry on and a named instance stays that instance. When that
/// fails, exiting with failure has the service manager start the new binary instead.
fn restart(executable: &Path) -> ExitCode {
    use std::os::unix::process::CommandExt;

    log::info("Restarting on the updated agent");

    let error = std::process::Command::new(executable)
        .args(["agent", "run"])
        .exec();

    log::error("Could not restart on the updated agent", error);
    ExitCode::FAILURE
}

fn print_private_folders() {
    match private_folders::load() {
        Ok(folders) if folders.is_empty() => {}
        Ok(folders) => println!("Sessions kept here from: {}", folders.paths().join(", ")),
        Err(error) => println!(
            "No sessions are sent, because {} can't be read: {}",
            error.path, error.message
        ),
    }
}

fn status() -> ExitCode {
    let (config, policy) = match (config::load_agent_config(), config::load_policy()) {
        (Err(error), _) | (_, Err(error)) => {
            return report_failure(&format!("Could not read {}: {}", error.path, error.message));
        }
        (Ok(config), Ok(policy)) => (config, policy),
    };

    match config {
        None => println!(
            "FleetFrog agent {} (Rust)\nNot paired. Create a pairing code in the dashboard, under Fleet › Add machine, and run its command.",
            machine::agent_build()
        ),
        Some(config) => {
            let service = match runtime().block_on(service::is_running()) {
                Ok(true) => "running".into(),
                Ok(false) => "not running. Start it with `fleetfrog agent install`.".into(),
                Err(error) => format!("couldn't be checked. {error}"),
            };
            let tiers: Vec<&str> = policy
                .allowed_tiers
                .iter()
                .map(|tier| tier.as_str())
                .collect();

            println!(
                "FleetFrog agent {} (Rust)\nService: {service}\nService log: {}\nHub: {}\nMachine: {}\nHub certificate: {}\nCredentials: {}\nAllowed actions: {} ({})\nAudit log: {}",
                machine::agent_build(),
                service::log_location(),
                config.agent_url,
                config.machine_id,
                if config.certificate_pem.is_none() {
                    "publicly trusted"
                } else {
                    "pinned at pairing"
                },
                config::config_path(),
                if tiers.is_empty() {
                    "none".to_string()
                } else {
                    tiers.join(", ")
                },
                config::policy_path(),
                audit::audit_log_path()
            );
        }
    }

    print_private_folders();

    ExitCode::SUCCESS
}

fn service_command(arguments: &[String], json: bool) -> ExitCode {
    let runtime = runtime();

    match arguments.first().map(String::as_str) {
        Some("install") => match runtime.block_on(service::install()) {
            Ok(definition) if json => {
                println!("{}", json!({"installed":true,"definition":definition}));
                ExitCode::SUCCESS
            }
            Ok(definition) if cfg!(target_os = "linux") => {
                println!(
                    "Installed and started {definition}.\nTo keep it running while you are logged out, run `loginctl enable-linger`."
                );
                ExitCode::SUCCESS
            }
            Ok(definition) => {
                println!("Installed and started {definition}.");
                ExitCode::SUCCESS
            }
            Err(service::ServiceError::CommandFailed(message)) => {
                report_failure(&format!("Could not start the service: {message}"))
            }
            Err(service::ServiceError::FileFailed { path, message }) => {
                report_failure(&format!("Could not write {path}: {message}"))
            }
        },
        Some("uninstall") => match runtime.block_on(service::uninstall()) {
            Ok(definition) => {
                if json {
                    println!("{}", json!({"installed":false,"definition":definition}));
                } else {
                    println!("Stopped the agent and removed {definition}.");
                }
                ExitCode::SUCCESS
            }
            Err(service::ServiceError::CommandFailed(message)) => {
                report_failure(&format!("Could not remove the service: {message}"))
            }
            Err(service::ServiceError::FileFailed { path, message }) => {
                report_failure(&format!("Could not remove {path}: {message}"))
            }
        },
        _ => usage_error("Expected `agent install` or `agent uninstall`."),
    }
}

fn list_not_updated(error: config::ConfigUnavailable) -> ExitCode {
    let failed = report_failure(&format!(
        "Could not update the list of folders. {}: {}",
        error.path, error.message
    ));

    print_private_folders();
    failed
}

fn full_path(folder: &str) -> Result<String, ExitCode> {
    if folder.is_empty() || folder.starts_with('-') {
        return Err(usage_error(&format!(
            "Expected a folder, not \"{folder}\"."
        )));
    }

    let current = std::env::current_dir()
        .ok()
        .and_then(|path| path.into_os_string().into_string().ok())
        .unwrap_or_else(|| "/".into());

    Ok(paths::resolve(
        &current,
        &paths::expand_home(folder, &paths::home()),
    ))
}

fn keep_sessions(folder: &str, json: bool) -> ExitCode {
    if !private_folders::is_folder_or_missing(folder) {
        return report_failure(&format!("{folder} is a file. Choose a folder."));
    }

    match private_folders::keep(folder) {
        Err(error) => return list_not_updated(error),
        Ok(changed) if json => {
            println!(
                "{}",
                json!({"folder":folder,"allowed":false,"changed":changed,"missing":private_folders::is_missing(folder)})
            );
            return ExitCode::SUCCESS;
        }
        Ok(false) => println!("Sessions from {folder} already stay on this machine."),
        Ok(true) => println!(
            "Sessions from {folder} now stay on this machine. Any already on the hub stay there until you delete them."
        ),
    }

    if private_folders::is_missing(folder) {
        println!("{folder} doesn't exist, so check its spelling.");
    }

    ExitCode::SUCCESS
}

fn share_sessions(folder: &str, json: bool) -> ExitCode {
    match private_folders::share(folder) {
        Err(error) => list_not_updated(error),
        Ok(Err(private_folders::NotShared::NotListed)) => report_failure(&format!(
            "{folder} isn't a folder you chose. Run `fleetfrog status` to see them."
        )),
        Ok(Err(private_folders::NotShared::Inside(outer))) => report_failure(&format!(
            "Sessions from {folder} still stay on this machine, because it's inside {outer}."
        )),
        Ok(Ok(())) => {
            if json {
                println!("{}", json!({"folder":folder,"allowed":true,"changed":true}));
            } else {
                println!("Sessions from {folder} can be sent to the hub again.");
            }
            ExitCode::SUCCESS
        }
    }
}

/// Allows or denies one tier. A running agent picks the change up at its next heartbeat.
fn set_tier(arguments: &[String], allow: bool, json: bool) -> ExitCode {
    let tier = match parse_tier(arguments.first()) {
        Ok(tier) => tier,
        Err(code) => return code,
    };

    match (tier, arguments.get(1..).unwrap_or_default()) {
        (_, []) => {}
        (Tier::Sessions, [folder]) if !folder.starts_with('-') => {
            return match full_path(folder) {
                Err(code) => code,
                Ok(folder) if allow => share_sessions(&folder, json),
                Ok(folder) => keep_sessions(&folder, json),
            };
        }
        (Tier::Sessions, _) => return usage_error("Choose one folder at a time."),
        _ => return usage_error("Only sessions can be allowed or denied for one folder."),
    }

    let (allowed, denied, verb) = if allow {
        (vec![tier], vec![], "allowed")
    } else {
        (vec![], vec![tier], "denied")
    };

    match config::change_policy(&allowed, &denied) {
        Err(error) => report_failure(&format!(
            "Could not update the policy at {}: {}",
            error.path, error.message
        )),
        Ok(change) => {
            if json {
                println!(
                    "{}",
                    json!({"tier":tier.as_str(),"allowed":allow,"changed":change.changed,"replacedDamagedPolicy":change.replaced_damaged})
                );
                return ExitCode::SUCCESS;
            }
            if change.replaced_damaged {
                println!(
                    "The saved policy at {} couldn't be read, so it was replaced.",
                    config::policy_path()
                );
            }

            if change.changed {
                println!(
                    "{} now {verb} on this machine. The hub sees the change within 15 seconds.",
                    tier.subject(true)
                );
            } else {
                println!("{} already {verb} on this machine.", tier.subject(false));
            }

            if allow && tier == Tier::Sessions {
                print_private_folders();
            }

            ExitCode::SUCCESS
        }
    }
}

/// Asks before updating. Without a terminal to ask on, `--yes` has to say so up front.
fn confirm(version: &str) -> Result<bool, ExitCode> {
    if !std::io::stdin().is_terminal() {
        return Err(report_failure(
            "Standard input isn't a terminal, so the update can't be confirmed. Pass --yes to update without asking.",
        ));
    }

    print!("Update the agent to {version}? [y/N] ");
    let _ = std::io::stdout().flush();

    let mut answer = String::new();

    if std::io::stdin().read_line(&mut answer).is_err() {
        return Ok(false);
    }

    Ok(matches!(
        answer.trim().to_ascii_lowercase().as_str(),
        "y" | "yes"
    ))
}

/// Prints what changed in the agent after `installed`, up to `target`.
fn print_changes(runtime: &tokio::runtime::Runtime, installed: &str, target: &str) {
    let page = update::changelog::page_url(target);

    match runtime.block_on(update::changelog::fetch(target)) {
        Err(error) => println!("Could not fetch the changelog: {error}."),
        Ok(markdown) => {
            let releases =
                update::changelog::between(update::changelog::parse(&markdown), installed, target);
            let (lines, omitted) =
                update::changelog::summarise(&releases, update::changelog::ENTRY_LIMIT);

            if lines.is_empty() {
                println!("The agent has no changes of its own between {installed} and {target}.");
            } else {
                println!(
                    "Changes to the agent since {installed}:\n\n{}\n",
                    lines.join("\n")
                );
            }

            if omitted > 0 {
                println!(
                    "Plus {omitted} more {}.",
                    if omitted == 1 { "change" } else { "changes" }
                );
            }
        }
    }

    println!("Full changelog: {page}\n");
}

/// Updates the agent to the version its hub runs, after showing what changed and asking. A
/// service moves to the new binary and restarts on it, as the install script does.
fn update_command(arguments: &[String], json: bool) -> ExitCode {
    let mut yes = false;

    for argument in arguments {
        match argument.as_str() {
            "-y" | "--yes" if !yes => yes = true,
            flag if flag.starts_with('-') => {
                return usage_error("Unknown option.");
            }
            _ => return usage_error("Unexpected argument."),
        }
    }

    if !update::UPDATES_ITSELF {
        return report_failure(update::BUILT_FROM_SOURCE);
    }

    let config = match config::load_agent_config() {
        Err(error) => {
            return report_failure(&format!(
                "Could not read the pairing from {}: {}",
                error.path, error.message
            ));
        }
        Ok(config) => config,
    };
    let runtime = runtime();
    let current = machine::AGENT_VERSION;
    let target = match config.as_ref() {
        Some(config) => runtime.block_on(update::target_version(config)),
        None => client::connection::account()
            .and_then(|a| runtime.block_on(a.version()))
            .map_err(update::TargetError::Failed),
    };
    let target = match target {
        Ok(version) => version,
        Err(update::TargetError::Unreachable(message)) => {
            return report_failure(&format!("Could not reach the hub: {message}"));
        }
        Err(update::TargetError::MachineRemoved) => {
            return report_failure(
                "The hub no longer recognises this machine. Pair it again from the dashboard.",
            );
        }
        Err(update::TargetError::Failed(message)) => {
            return report_failure(&format!(
                "The hub couldn't say which version to run: {message}"
            ));
        }
    };

    if json {
        if update::compare_versions(current, &target) != std::cmp::Ordering::Less {
            println!(
                "{}",
                json!({"version":current,"hubVersion":target,"updated":false})
            );
            return ExitCode::SUCCESS;
        }
        if !yes {
            return usage_error("Use --yes to update when requesting JSON.");
        }
    } else {
        match update::compare_versions(current, &target) {
            std::cmp::Ordering::Equal => {
                println!("The agent is up to date with the hub on {current}.");
                return ExitCode::SUCCESS;
            }
            std::cmp::Ordering::Greater => {
                println!(
                    "The agent runs {current}, which is newer than the hub's {target}. Update the hub to match."
                );
                return ExitCode::SUCCESS;
            }
            std::cmp::Ordering::Less => {}
        }

        println!("The hub runs {target}, and this agent runs {current}.\n");
        print_changes(&runtime, current, &target);

        if !yes {
            match confirm(&target) {
                Err(code) => return code,
                Ok(false) => {
                    println!("The agent wasn't updated.");
                    return ExitCode::SUCCESS;
                }
                Ok(true) => {}
            }
        }
    }
    let executable = match runtime.block_on(update::install(&target)) {
        Ok(executable) => executable,
        Err(message) => return report_failure(&message),
    };

    if !json {
        println!("Updated the agent to {target} at {}.", executable.display());
    }

    if config.is_none() || !service::is_installed() {
        if json {
            println!(
                "{}",
                json!({"version":target,"updated":true,"restarted":false})
            );
        } else {
            println!(
                "Restart any agent started with `fleetfrog agent run` to use the new version."
            );
        }
        return ExitCode::SUCCESS;
    }

    // Installing the service from the new binary moves it here and restarts it on the new version.
    match std::process::Command::new(&executable)
        .args(["agent", "install"])
        .stdout(std::process::Stdio::null())
        .status()
    {
        Ok(status) if status.success() => {
            if json {
                println!(
                    "{}",
                    json!({"version":target,"updated":true,"restarted":true})
                );
            }
            ExitCode::SUCCESS
        }
        Ok(_) => report_failure(
            "The agent's service didn't restart. Run `fleetfrog agent install` to try again.",
        ),
        Err(error) => report_failure(&format!(
            "The agent's service didn't restart: {error}. Run `fleetfrog agent install` to try again."
        )),
    }
}

fn checked_version(mode: update::Check) -> ExitCode {
    match runtime().block_on(update::check(mode)) {
        Ok(()) => {
            println!("{}", machine::AGENT_VERSION);
            ExitCode::SUCCESS
        }
        Err(message) => report_failure(message),
    }
}

fn main() -> ExitCode {
    let mut arguments: Vec<String> = std::env::args().skip(1).collect();
    let option = arguments
        .iter()
        .take_while(|s| s.as_str() != "--")
        .position(|arg| arg == "--json");
    let json = option.is_some();
    if arguments.is_empty()
        || arguments
            .iter()
            .any(|arg| matches!(arg.as_str(), "-h" | "--help"))
    {
        client::help::show(&arguments, json);
        return ExitCode::SUCCESS;
    }
    if let Some(name) = instance::current().filter(|name| !instance::is_valid(name)) {
        return report_failure(&format!(
            "{} is \"{name}\", but an instance name can only use lowercase letters, digits and single hyphens, such as dev.",
            instance::VARIABLE
        ));
    }

    if let Some(index) = option {
        arguments.remove(index);
        if arguments.is_empty() {
            return usage_error("Choose a command.");
        }
    }
    let structured = json || !std::io::stdout().is_terminal();
    let rest = &arguments[1..];
    match arguments[0].as_str() {
        "run" if !json && rest.is_empty() => run(),
        "service" if !json && rest == ["install"] && service::is_installed() => {
            service_command(rest, structured)
        }
        "check-update" if !json && rest.is_empty() => checked_version(update::Check::Update),
        "-v" | "--version"
            if !json
                && (rest.is_empty()
                    || (rest == ["--pair"] && update::staged_check().is_some())) =>
        {
            if let Some(mode) = update::staged_check() {
                return checked_version(if rest.is_empty() {
                    mode
                } else {
                    update::Check::Pair
                });
            }
            println!("{}", machine::agent_build());
            ExitCode::SUCCESS
        }
        "update" => update_command(rest, structured),
        "agent" => {
            let args = rest.get(1..).unwrap_or_default();
            match rest.first().map(String::as_str) {
                Some("run") if !json && args.is_empty() => run(),
                Some("pair") => pair(args, structured),
                Some("allow" | "deny") => set_tier(args, rest[0] == "allow", structured),
                Some("install" | "uninstall") if args.is_empty() => {
                    service_command(rest, structured)
                }
                None | Some("status") if args.is_empty() => client::status(false, json),
                _ => usage_error("Check the command with fleetfrog agent --help."),
            }
        }
        _ => client::dispatch(arguments, json),
    }
}
