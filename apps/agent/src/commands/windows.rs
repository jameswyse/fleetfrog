use std::process::ExitCode;
use std::sync::Arc;

use crate::cancel::Cancel;
use crate::connection::{AgentStopped, run_agent};
use crate::features::Recovery;
use crate::pairing::{PairError, check_invite, decode_pairing_string, redeem};
use crate::{config, instance, log, report_failure, runtime, usage_error, version};

const HELP: &str = r"The FleetFrog agent for Windows is an experiment. It reports this computer's details and its processor, memory and disk use.

Commands
  fleetfrog agent pair <pairing-string>  Pair this computer with a hub
  fleetfrog agent run                    Stay connected until you press Ctrl+C
  fleetfrog --version                    Show the version

Options for pair
  --insecure  Pair without TLS. Use it only on a network path that's already encrypted, such as Tailscale.";

fn pair(arguments: &[String]) -> ExitCode {
    let (options, values): (Vec<&String>, Vec<&String>) = arguments
        .iter()
        .partition(|argument| argument.starts_with('-'));

    if options.iter().any(|option| *option != "--insecure") {
        return usage_error("Unknown option.");
    }

    let [pairing_string] = values[..] else {
        return usage_error("Add the pairing string from the dashboard, and nothing else.");
    };
    let Some(invite) = decode_pairing_string(pairing_string) else {
        return report_failure(
            "That is not a FleetFrog pairing string. Copy only the word that starts with ffp1_ from the command in the dashboard.",
        );
    };
    let agent_url = invite.agent_url.clone();
    let paired = runtime()
        .block_on(async {
            let checked = check_invite(invite, !options.is_empty()).await?;

            redeem(checked, Vec::new()).await
        })
        .and_then(|paired| {
            config::save_agent_config(&paired).map_err(PairError::ConfigUnavailable)?;
            Ok(paired.machine_id)
        });

    match paired {
        Ok(machine_id) => {
            println!(
                "Paired as machine {machine_id}. Credentials saved to {}.\nRun `.\\fleetfrog.exe agent run` and leave its window open to stay connected.",
                config::config_path()
            );
            ExitCode::SUCCESS
        }
        Err(PairError::HubRefused) => report_failure(&format!(
            "{} It may be too old to know about Windows. Update the hub, get a new pairing code and try again.",
            PairError::HubRefused.describe(&agent_url)
        )),
        Err(error) => report_failure(&error.describe(&agent_url)),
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

fn run() -> ExitCode {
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
        AgentStopped::NotPaired => report_failure(
            "This computer isn't paired yet. Add a machine in the dashboard, copy the word that starts with ffp1_ from its command and run `.\\fleetfrog.exe agent pair <pairing-string>`.",
        ),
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

pub fn main() -> ExitCode {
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
        ["agent", "pair", ..] => pair(&arguments[2..]),
        _ => usage_error("This experimental Windows agent has only a few commands."),
    }
}
