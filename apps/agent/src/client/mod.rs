mod arguments;
pub(crate) mod connection;
pub mod help;
mod library;
mod output;
mod select;
mod settings;
mod sign_in;

use crate::{config, runtime, service};
use serde_json::{Value, json};
use std::{
    io::{self, IsTerminal, Write},
    process::ExitCode,
};

fn diagnostic(raw: &str, reason: &str, code: u8) -> ExitCode {
    let problem = serde_json::from_str::<Value>(raw)
        .ok()
        .filter(|p| p["message"].is_string())
        .unwrap_or_else(|| json!({"reason":reason,"message":raw}));
    if io::stderr().is_terminal() {
        let _ = writeln!(
            io::stderr(),
            "{}",
            output::text(&problem["message"]).trim_end()
        );
    } else {
        let _ = writeln!(io::stderr(), "{problem}");
    }
    ExitCode::from(
        if matches!(
            problem["reason"].as_str(),
            Some("Invalid" | "InvalidAction")
        ) {
            2
        } else {
            code
        },
    )
}

fn report_failure(message: &str) -> ExitCode {
    diagnostic(message, "Failed", 1)
}

fn usage_error(message: &str) -> ExitCode {
    diagnostic(
        &format!("{message} Run fleetfrog --help for usage."),
        "Invalid",
        2,
    )
}

pub fn output_status(result: io::Result<()>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) if error.kind() == io::ErrorKind::BrokenPipe => ExitCode::SUCCESS,
        Err(error) => report_failure(&format!("Could not write the result: {error}")),
    }
}

pub fn output_line(value: impl std::fmt::Display) -> ExitCode {
    output_status(writeln!(io::stdout(), "{value}"))
}

pub fn status(include_client: bool, json: bool) -> ExitCode {
    let json = json || !io::stdout().is_terminal();
    let mut result = json!({});
    if include_client {
        match connection::sign_in_status() {
            Ok(Some((hub, source))) => {
                result["client"] = json!({"hub":hub,"source":source});
                if !json {
                    println!("Client sign-in: {hub} ({source})");
                }
            }
            Ok(None) => {
                result["client"] = Value::Null;
                if !json {
                    println!("Client sign-in: not signed in");
                }
            }
            Err(message) => return report_failure(&message),
        }
    }
    if !json {
        return crate::status();
    }
    result["agent"] = match config::load_agent_config() {
        Ok(None) => Value::Null,
        Ok(Some(pairing)) => {
            let Ok(policy) = config::load_policy() else {
                return report_failure("Could not read the agent policy.");
            };
            let Ok(private) = crate::private_folders::load() else {
                return report_failure("Could not read the private folders.");
            };
            json!({"privateFolders":private.paths(),"machineId":pairing.machine_id,"hub":pairing.agent_url,"certificatePinned":pairing.certificate_pem.is_some(),"serviceInstalled":service::is_installed(),
                "serviceRunning":runtime().block_on(service::is_running()).ok(),"allowed":policy.allowed_tiers.iter().map(|tier|tier.as_str()).collect::<Vec<_>>()})
        }
        Err(_) => return report_failure("Could not read the machine pairing."),
    };
    output_line(result)
}

fn finish(answer: Result<Value, String>, json: bool) -> ExitCode {
    match answer {
        Err(message) => report_failure(&message),
        Ok(value) => {
            if json || !io::stdout().is_terminal() {
                output_line(value)
            } else {
                output_status(write!(io::stdout(), "{}", output::text(&value)))
            }
        }
    }
}

pub fn dispatch(args: Vec<String>, json: bool) -> ExitCode {
    let Some(group) = args.first().map(String::as_str) else {
        return usage_error("Choose a command.");
    };
    let rest = &args[1..];
    match group {
        "login" => {
            let mut manual = false;
            let mut insecure = false;
            let mut hub = None;
            for arg in rest {
                match arg.as_str() {
                    "--insecure" if !insecure => insecure = true,
                    "--no-browser" if !manual => manual = true,
                    url if !url.starts_with('-') && hub.is_none() => hub = Some(url),
                    _ => {
                        return usage_error(
                            "Use fleetfrog login [hub-url] [--no-browser] [--insecure].",
                        );
                    }
                }
            }
            return finish(
                runtime().block_on(sign_in::login(hub, manual, insecure)),
                json,
            );
        }
        "logout" if rest.is_empty() => return finish(runtime().block_on(sign_in::logout()), json),
        "status" if rest.is_empty() => return status(true, json),
        "agent" if rest.is_empty() || rest == ["status"] => return status(false, json),
        "mcp" if rest.is_empty() && !json => {
            return match connection::account()
                .and_then(|account| runtime().block_on(account.serve()))
            {
                Ok(()) => ExitCode::SUCCESS,
                Err(reason) => report_failure(&reason),
            };
        }
        _ => {}
    }
    let (name, tail) = if group == "guide" {
        (group.to_string(), rest)
    } else if let Some(verb) = rest.first().filter(|s| !s.starts_with('-')) {
        (format!("{group}-{verb}"), &rest[1..])
    } else {
        (format!("{group}-{}", arguments::default_verb(group)), rest)
    };
    let Some(command) = arguments::commands().into_iter().find(|c| c.name == name) else {
        return usage_error("Unknown command or unexpected argument.");
    };
    let request = match command.parse(tail) {
        Ok(parsed) => parsed,
        Err(msg) => return usage_error(&msg),
    };
    let account = match connection::account() {
        Ok(account) => account,
        Err(reason) => return report_failure(&reason),
    };
    finish(
        runtime().block_on(execute(&account, &command, request)),
        json,
    )
}

async fn execute(
    account: &connection::Account,
    command: &arguments::Command,
    mut request: arguments::Request,
) -> Result<Value, String> {
    let name = command.name.as_str();
    if !command.fleet_areas.is_empty() {
        return account.settings(request, command).await;
    }
    let input = &mut request.input;
    account.resolve(name, input).await?;
    if name == "projects-find"
        && ["path", "remote", "jira"]
            .iter()
            .all(|k| input.get(*k).is_none())
    {
        return account.find_here(input).await;
    }
    match name {
        "library-save" => return account.save(request.input, request.paths).await,
        "library-download" => return account.download(request.input, request.paths.first()).await,
        "library-search" | "library-list" if input["sha256"].is_string() => {
            input["sha256"] = json!(library::checksum(input["sha256"].as_str().unwrap())?)
        }
        _ => {}
    }
    if input.get("commandId").is_some() {
        let mut ids = json!({});
        for field in &command.fields {
            if field.generate
                || (matches!(field.key.as_str(), "revision" | "linkId" | "project")
                    && input.get(&field.key).is_some())
            {
                ids[&field.key] = input[&field.key].clone();
            }
        }
        let _ = writeln!(io::stderr(), "{ids}");
    }
    let result = account.call(&command.tool, request.input).await?;
    if (name == "repos-show" && result["repositories"] == json!([]))
        || (name == "machines-show" && result["machines"] == json!([]))
    {
        return Err("No matching entry. Check the name or ID.".into());
    }
    Ok(result)
}
