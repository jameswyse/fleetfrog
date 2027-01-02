use std::io::{IsTerminal, Write};
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use serde_json::json;

#[cfg(target_os = "macos")]
use crate::menu_bar;
use crate::pairing::PairingInvite;
use crate::pairing::browser::Hub;
use crate::protocol::Tier;
use crate::{
    cancel, client, config, connection, installed_app, instance, library_folders, log, management,
    pairing, paths, policy, private_folders, report_failure, runtime, service, transfer, update,
    usage_error, version,
};

fn parse_tier(value: Option<&String>) -> Result<Tier, ExitCode> {
    match value {
        None => Err(usage_error(
            "Missing the tier: repositories, git, cleanup, update, sessions, containers, container-control, container-cleanup, send, receive, t3-projects, skills, library-folders or management.",
        )),
        Some(value) => Tier::parse(value).ok_or_else(|| {
            usage_error("Unknown tier. Expected repositories, git, cleanup, update, sessions, containers, container-control, container-cleanup, send, receive, t3-projects, skills, library-folders or management.")
        }),
    }
}

enum Pairing {
    Invite(PairingInvite),
    Approval(Hub),
}

fn pair(arguments: &[String], json: bool) -> ExitCode {
    let mut target = None;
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
            value if target.is_none() => target = Some(value.to_string()),
            _ => return usage_error("Unexpected argument."),
        }
    }

    let Some(target) = target else {
        return usage_error("Missing the hub's address, or a pairing string from the dashboard.");
    };
    let runtime = runtime();
    let pairing = if target.contains("://") {
        match runtime.block_on(Hub::check(&target, insecure)) {
            Ok(hub) => Pairing::Approval(hub),
            Err(error) => return report_failure(&error.describe(&target)),
        }
    } else {
        match pairing::decode_pairing_string(&target) {
            Some(invite) => Pairing::Invite(invite),
            None => {
                return report_failure(
                    "That is not a FleetFrog pairing string. Copy the command again from the dashboard, or give the hub's address, such as https://hub.example.com.",
                );
            }
        }
    };

    if management::enabled() {
        eprintln!(
            "Dashboard management stays on for the hub you're pairing with. To turn it off, run `fleetfrog agent deny management`."
        );
    } else if allow.contains(&Tier::Management) {
        eprintln!("{}", management::WARNING);
    } else if !json && std::io::stdin().is_terminal() {
        println!("{}", management::WARNING);
        print!("Let admins manage permissions from the dashboard? [y/N] ");
        let _ = std::io::stdout().flush();
        let mut answer = String::new();
        if std::io::stdin().read_line(&mut answer).is_ok()
            && matches!(answer.trim().to_ascii_lowercase().as_str(), "yes" | "y")
        {
            allow.push(Tier::Management);
        }
    }
    let invite = match pairing {
        Pairing::Invite(invite) => invite,
        Pairing::Approval(hub) => match runtime.block_on(hub.approve()) {
            Ok(invite) => invite,
            Err(error) => return report_failure(&error.describe(&target)),
        },
    };
    let agent_url = invite.agent_url.clone();
    match runtime.block_on(policy::pair_and_allow(invite, insecure, &allow)) {
        Ok(machine_id) => {
            if json {
                return client::output_line(json!({"machineId":machine_id,"paired":true}));
            }
            println!(
                "Paired as machine {machine_id}. Credentials saved to {}.\nRun `fleetfrog agent install` to keep the agent running, or `fleetfrog agent run` to try it in this terminal.",
                config::config_path()
            );
            ExitCode::SUCCESS
        }
        Err(policy::PolicyPairError::Policy(error)) => report_failure(&format!(
            "Could not update the policy at {}: {}",
            error.path, error.message
        )),
        Err(policy::PolicyPairError::Pairing(error)) => report_failure(&error.describe(&agent_url)),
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

    let recovery = std::sync::Arc::new(update::Recovery::start().unwrap_or_else(|error| {
        log::warning("Could not read the pending agent update", error);
        update::Recovery::default()
    }));
    let installed = recovery
        .installed
        .clone()
        .or_else(|| service::agent_executable().ok())
        .unwrap_or_default();
    let runtime = runtime();
    transfer::recover();
    let stopped = runtime.block_on(async {
        let stopping = cancel::Cancel::new();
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
        let mut running = std::pin::pin!(connection::run_agent(stopping.clone(), recovery.clone()));
        let stopped = tokio::select! {
            stopped = &mut running => Some(stopped),
            () = installed_app::removed(&installed) => {
                stopping.cancel();
                running.await;
                None
            }
        };

        signals.abort();
        stopped
    });

    transfer::shutdown();
    runtime.shutdown_timeout(LONGEST_WAIT_FOR_LAST_READS);

    let Some(stopped) = stopped else {
        return stop_without_app(&installed);
    };

    match stopped {
        connection::AgentStopped::NotPaired => {
            eprintln!(
                "This machine is not paired yet. Run `fleetfrog agent pair <hub-address>` first."
            );
            ExitCode::SUCCESS
        }
        connection::AgentStopped::MachineRemoved => {
            eprintln!(
                "The hub no longer recognises this machine. Pair it again from the dashboard."
            );
            ExitCode::SUCCESS
        }
        connection::AgentStopped::ConfigUnavailable(error) => report_failure(&format!(
            "Could not read the pairing from {}: {}",
            error.path, error.message
        )),
        connection::AgentStopped::Stopped => ExitCode::from(130),
        connection::AgentStopped::PairingChanged => match recovery.running_executable() {
            Ok(path) => restart(&path, &installed),
            Err(error) => report_failure(&format!("Could not restart the agent: {error}")),
        },
        connection::AgentStopped::Updated { executable } => restart(&executable, &installed),
    }
}

fn restart(executable: &Path, installed: &Path) -> ExitCode {
    use std::os::unix::process::CommandExt;

    log::info("Restarting the agent");

    let error = std::process::Command::new(executable)
        .args(["agent", "run"])
        .exec();

    log::error("Could not restart the agent", error);

    if let Some(app) = installed_app::around(installed)
        && runtime().block_on(installed_app::stays_missing(app))
    {
        return stop_without_app(installed);
    }

    ExitCode::FAILURE
}

fn stop_without_app(installed: &Path) -> ExitCode {
    log::info("The app was removed, so the agent won't start again");
    update::discard_removed_app(installed);
    service::forget_removed_app(installed);
    ExitCode::SUCCESS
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

pub fn status(screen: &client::terminal::Screen, client: Option<&str>) -> ExitCode {
    let (config, policy) = match (config::load_agent_config(), policy::load_policy()) {
        (Err(error), _) | (_, Err(error)) => {
            return report_failure(&format!("Could not read {}: {}", error.path, error.message));
        }
        (Ok(config), Ok(policy)) => (config, policy),
    };
    let service = config.as_ref().map(|_| {
        runtime()
            .block_on(service::is_running())
            .map_err(|error| error.to_string())
    });
    let kept_here = private_folders::load()
        .map(|folders| folders.paths().join(", "))
        .map_err(|error| format!("{} can't be read: {}", error.path, error.message));
    let text = client::this_machine::text(
        screen,
        &client::this_machine::Status {
            client,
            pairing: config.as_ref(),
            policy: &policy,
            service,
            kept_here,
        },
    );
    client::output_status(write!(std::io::stdout(), "{text}"))
}

fn service_command(arguments: &[String], json: bool) -> ExitCode {
    let runtime = runtime();

    match arguments.first().map(String::as_str) {
        Some("install") => match runtime.block_on(service::install(None)) {
            Ok(definition) if json => {
                client::output_line(json!({"installed":true,"definition":definition}))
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
                    return client::output_line(json!({"installed":false,"definition":definition}));
                }
                println!("Stopped the agent and removed {definition}.");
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

    if management::enabled() {
        eprintln!(
            "The hub can remove this exclusion. To stop it, run `fleetfrog agent deny management`."
        );
    }
    let missing = private_folders::is_missing(folder).unwrap_or_else(|_| {
        eprintln!("Couldn't check whether {folder} exists. Check the path and folder permissions.");
        false
    });
    match private_folders::keep(folder) {
        Err(error) => return list_not_updated(error),
        Ok(changed) if json => {
            return client::output_line(
                json!({"folder":folder,"allowed":false,"changed":changed,"missing":missing}),
            );
        }
        Ok(false) => println!("Sessions from {folder} already stay on this machine."),
        Ok(true) => println!(
            "Sessions from {folder} now stay on this machine. Any already on the hub stay there until you delete them."
        ),
    }

    if missing {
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
            "Sessions from {folder} still stay on this machine because {outer} also excludes them."
        )),
        Ok(Ok(())) => {
            if json {
                return client::output_line(json!({"folder":folder,"allowed":true,"changed":true}));
            }
            println!("Sessions from {folder} can be sent to the hub again.");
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
        (Tier::Send | Tier::Receive, rest) if allow || !rest.is_empty() => {
            let folder = match rest {
                [] => None,
                [path] => match full_path(path) {
                    Ok(path) => Some(path),
                    Err(code) => return code,
                },
                _ => return usage_error("Choose one folder at a time."),
            };
            match transfer::access::change(tier, folder.as_deref(), allow) {
                Err(e) => return report_failure(&e),
                Ok(transfer::access::Change::Covered(parent)) => {
                    let command = format!(
                        "fleetfrog agent deny {} {}",
                        tier.as_str(),
                        client::shell_word(&parent)
                    );
                    if json {
                        let _ = client::output_line(
                            json!({"folder":folder,"allowed":true,"parent":parent,"command":command}),
                        );
                        return ExitCode::FAILURE;
                    }
                    return report_failure(&format!(
                        "The folder is still shared through {}. To stop sharing that parent folder, run `{command}`.",
                        client::clean(&parent)
                    ));
                }
                Ok(transfer::access::Change::Removed) => {
                    if json {
                        return client::output_line(json!({"folder":folder,"allowed":false}));
                    }
                    println!("Removed the folder from the {} list.", tier.as_str());
                    return ExitCode::SUCCESS;
                }
                Ok(transfer::access::Change::SetTier) => {}
            }
        }
        (Tier::LibraryFolders, rest) if allow || !rest.is_empty() => {
            let folder = match rest {
                [] => None,
                [path] => match full_path(path) {
                    Ok(path) => Some(path),
                    Err(code) => return code,
                },
                _ => return usage_error("Choose one folder at a time."),
            };
            match show_in_library(folder.as_deref(), allow, json) {
                Ok(()) => {}
                Err(code) => return code,
            }
        }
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

    if allow && tier == Tier::Management {
        eprintln!("{}", management::WARNING);
    }
    let (allowed, denied, verb) = if allow {
        (vec![tier], vec![], "allowed")
    } else {
        (vec![], vec![tier], "denied")
    };

    match policy::change_policy(&allowed, &denied) {
        Err(error) => report_failure(&format!(
            "Could not update the policy at {}: {}",
            error.path, error.message
        )),
        Ok(change) => {
            if !allow && management::enabled() {
                eprintln!(
                    "The hub can turn this back on. To stop it, run `fleetfrog agent deny management`."
                );
            }
            if allow
                && (change.replaced_damaged || matches!(tier, Tier::Git | Tier::Cleanup))
                && policy::load_policy().is_ok_and(|policy| !policy.allows(Tier::Repositories))
            {
                eprintln!(
                    "“{}” is off on this machine. To turn it on, run `fleetfrog agent allow repositories`.",
                    Tier::Repositories.name()
                );
            }
            if json {
                return client::output_line(
                    json!({"tier":tier.as_str(),"allowed":allow,"changed":change.changed,"replacedDamagedPolicy":change.replaced_damaged}),
                );
            }
            if change.replaced_damaged {
                println!(
                    "The saved policy at {} couldn't be read, so it was replaced.",
                    policy::policy_path()
                );
            }

            if change.changed {
                println!(
                    "“{}” is now {verb} on this machine. The hub sees the change within 15 seconds.",
                    tier.name()
                );
            } else {
                println!("“{}” was already {verb} on this machine.", tier.name());
            }

            if allow && tier == Tier::Sessions {
                print_private_folders();
            }
            if allow
                && tier == Tier::LibraryFolders
                && let Ok(shared) = library_folders::shared::read()
            {
                println!(
                    "Folders shown in the Library: {}",
                    shared.paths().join(", ")
                );
            }

            ExitCode::SUCCESS
        }
    }
}

fn show_in_library(folder: Option<&str>, allow: bool, json: bool) -> Result<(), ExitCode> {
    use library_folders::shared::{self, Removal};

    let Some(folder) = folder.filter(|_| !allow) else {
        return shared::allow(folder).map_err(|message| report_failure(&message));
    };
    match shared::deny(folder).map_err(|message| report_failure(&message))? {
        Removal::Emptied => Ok(()),
        Removal::Removed => Err(if json {
            client::output_line(json!({"folder":folder,"allowed":false}))
        } else {
            println!("Removed the folder from the Library.");
            ExitCode::SUCCESS
        }),
        Removal::StillShown(parent) => {
            let command = format!(
                "fleetfrog agent deny library-folders {}",
                client::shell_word(&parent)
            );
            Err(if json {
                client::output_line(
                    json!({"folder":folder,"allowed":true,"parent":parent,"command":command}),
                )
            } else {
                println!(
                    "Removed the folder from the list. It's still shown through {}. To stop showing that folder, run `{command}`.",
                    client::clean(&parent)
                );
                ExitCode::SUCCESS
            })
        }
    }
}

fn transfer_files(arguments: &[String], json: bool) -> ExitCode {
    use transfer::access::{self, Group, Joined};

    match arguments {
        [only] if only == "--code" => return show_linking_code(json),
        [only] if only == "--unlink" => return unlink_machine(json),
        _ => {}
    }

    let result = if arguments.is_empty() {
        access::configured().map(|settings| (settings, None))
    } else {
        let mut folders = Vec::new();
        let mut join = false;
        let mut new = false;
        let mut arguments = arguments.iter().peekable();
        while let Some(argument) = arguments.next() {
            match argument.as_str() {
                "--join" => join = true,
                "--new" => new = true,
                "--send" | "--receive" => {
                    let tier = if argument == "--send" {
                        Tier::Send
                    } else {
                        Tier::Receive
                    };
                    let folder =
                        if let Some(path) = arguments.next_if(|value| !value.starts_with('-')) {
                            match full_path(path) {
                                Ok(path) => path,
                                Err(code) => return code,
                            }
                        } else if tier == Tier::Receive {
                            match access::default_inbox() {
                                Ok(path) => path,
                                Err(error) => return report_failure(&error),
                            }
                        } else {
                            return report_failure("Give a folder after --send.");
                        };
                    folders.push((tier, folder));
                }
                _ => {
                    return report_failure(
                        "Use fleetfrog agent files [--join | --new] [--send folder] [--receive [folder]], or --code or --unlink alone.",
                    );
                }
            }
        }
        let group = match (join, new) {
            (true, true) => return report_failure("Choose either --join or --new."),
            (true, false) => match access::paired_machine()
                .and_then(|_| read_transfer_code().map_err(|error| error.to_string()))
            {
                Ok(code) => Group::Join(code),
                Err(error) => return report_failure(&error),
            },
            (false, true) => Group::New,
            (false, false) => Group::Current,
        };
        access::set_up(group, &folders)
            .map(|Joined { settings, new_code }| (Some(settings), new_code))
    };
    let (settings, code) = match result {
        Ok(result) => result,
        Err(error) => return report_failure(&error),
    };
    let paths = |tier| {
        settings
            .iter()
            .flat_map(|settings| settings.roots(tier))
            .map(|root| root.path.as_str())
            .collect::<Vec<_>>()
    };
    let (send, receive) = (paths(Tier::Send), paths(Tier::Receive));
    if json {
        return client::output_line(json!({"code":code,"send":send,"receive":receive}));
    }
    if let Some(code) = code {
        println!(
            "{}\nTo show it again, run fleetfrog agent files --code.",
            linking_steps(&code)
        );
    }
    for (direction, paths) in [("send", send), ("receive", receive)] {
        for path in paths {
            println!("{direction}  {path}");
        }
    }
    ExitCode::SUCCESS
}

fn linking_steps(code: &str) -> String {
    format!(
        "Linking code\n{code}\nKeep this private. On each other machine, update FleetFrog, then run fleetfrog agent files --join and enter this code."
    )
}

fn show_linking_code(json: bool) -> ExitCode {
    match transfer::access::linking_code() {
        Err(error) => report_failure(&error),
        Ok(code) if json => client::output_line(json!({"code":code})),
        Ok(code) => {
            println!("{}", linking_steps(&code));
            ExitCode::SUCCESS
        }
    }
}

fn unlink_machine(json: bool) -> ExitCode {
    match transfer::access::unlink() {
        Err(error) => report_failure(&error),
        Ok(()) if json => client::output_line(json!({"unlinked":true})),
        Ok(()) => {
            println!(
                "This machine is unlinked, and its transfer folders are no longer shared. Your other machines stay linked to each other, and their code still works."
            );
            ExitCode::SUCCESS
        }
    }
}

fn read_transfer_code() -> std::io::Result<String> {
    if std::io::stdin().is_terminal() {
        return rpassword::prompt_password("Linking code: ");
    }
    let mut line = String::new();
    std::io::stdin().read_line(&mut line)?;
    Ok(line.trim().to_owned())
}

#[cfg(target_os = "macos")]
fn show_menu_bar(arguments: &[String], json: bool) -> ExitCode {
    let visible = match arguments {
        [choice] if choice == "show" => true,
        [choice] if choice == "hide" => false,
        _ => return usage_error("Expected `agent menu-bar show` or `agent menu-bar hide`."),
    };

    match menu_bar::settings::change(|settings| settings.visible = visible) {
        Err(error) => report_failure(&format!("Could not save the menu bar settings: {error}.")),
        Ok(_) if json => client::output_line(json!({"visible":visible})),
        Ok(_) => {
            println!(
                "FleetFrog will be {} the menu bar within 15 seconds, while its agent runs.",
                if visible { "in" } else { "gone from" }
            );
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
    let current = version::AGENT_VERSION;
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
            return client::output_line(
                json!({"version":current,"hubVersion":target,"updated":false}),
            );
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
    let source = if config.is_some() {
        update::Source::Agent(None)
    } else {
        update::Source::Client
    };
    let executable = match runtime.block_on(update::install(&target, source)) {
        Ok(executable) => executable,
        Err(message) => return report_failure(&message),
    };

    if config.is_none() {
        if json {
            return client::output_line(json!({"version":target,"updated":true,"restarted":false}));
        }
        println!("Updated to {target} at {}.", executable.display());
        return ExitCode::SUCCESS;
    }

    let restarted = service::is_installed();
    if restarted {
        match std::process::Command::new(&executable)
            .args(["agent", "install"])
            .stdout(std::process::Stdio::null())
            .status()
        {
            Ok(status) if status.success() => {}
            Ok(_) => {
                return report_failure(
                    "The agent's service didn't restart. Run `fleetfrog agent install` to try again.",
                );
            }
            Err(error) => {
                return report_failure(&format!(
                    "The agent's service didn't restart: {error}. Run `fleetfrog agent install` to try again."
                ));
            }
        }
    }
    if json {
        return client::output_line(
            json!({"version":current, "pendingVersion":target,"updated":false,"restarted":restarted}),
        );
    }
    if restarted {
        println!("Restarted the agent to try {target}.");
    } else {
        println!("Start or restart `fleetfrog agent run` to try {target}.");
    }
    println!("The new version replaces {current} after two minutes connected to the hub.");
    ExitCode::SUCCESS
}

fn checked_version(mode: update::Check) -> ExitCode {
    match runtime().block_on(update::check(mode)) {
        Ok(()) => client::output_line(version::AGENT_VERSION),
        Err(message) => report_failure(message),
    }
}

pub fn main() -> ExitCode {
    #[cfg(target_os = "macos")]
    menu_bar::take_instance_from_bundle();

    let mut arguments: Vec<String> = std::env::args().skip(1).collect();
    let options = arguments
        .split(|arg| arg == "--")
        .next()
        .unwrap_or_default();
    let option = options.iter().position(|arg| arg == "--json");
    let json = option.is_some();
    #[cfg(target_os = "macos")]
    if arguments.is_empty() && menu_bar::is_installed_app() {
        return menu_bar::open();
    }
    if arguments.is_empty()
        || options
            .iter()
            .any(|arg| matches!(arg.as_str(), "-h" | "--help"))
    {
        return client::output_status(client::help::show(options, json));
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
        #[cfg(target_os = "macos")]
        "write-unsigned-app" if !json && rest.len() == 1 => {
            match menu_bar::write_unsigned_app(Path::new(&rest[0])) {
                Ok(()) => ExitCode::SUCCESS,
                Err(message) => report_failure(&message),
            }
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
            client::output_line(version::agent_build())
        }
        "update" => update_command(rest, structured),
        "agent" => {
            let args = rest.get(1..).unwrap_or_default();
            match rest.first().map(String::as_str) {
                Some("run") if !json && args.is_empty() => run(),
                Some("pair") => pair(args, structured),
                Some("files") => transfer_files(args, structured),
                Some("allow" | "deny") => set_tier(args, rest[0] == "allow", structured),
                #[cfg(target_os = "macos")]
                Some("menu-bar") => show_menu_bar(args, structured),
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
