mod arguments;
pub(crate) mod connection;
mod fallback;
pub mod help;
mod library;
mod page;
pub(crate) use page::{clean, shell_word};
mod retry;
mod select;
mod settings;
mod sign_in;
mod ssh;
pub mod terminal;
pub mod this_machine;
mod values;
pub mod views;

use crate::{config, policy, runtime, service};
use page::Page;
use serde_json::{Value, json};
use std::{
    io::{self, Write},
    process::ExitCode,
};
use terminal::{Screen, Tone};

fn diagnostic(raw: &str, reason: &str, code: u8) -> ExitCode {
    let problem = serde_json::from_str::<Value>(raw)
        .ok()
        .filter(|p| p["message"].is_string())
        .unwrap_or_else(|| json!({"reason":reason,"message":raw}));
    if let Some(screen) = Screen::of(&io::stderr()) {
        let mut page = Page::new(&screen);
        let message = problem["message"].as_str().unwrap_or(raw);
        page.prose(0, Tone::Bad, message, None);
        views::library::refusal(&mut page, &problem);
        if let Some(id) = problem["inspectionId"].as_str() {
            page.prose(0, Tone::Plain, &format!("Inspection {id}"), None);
        }
        if let Some(changes) = retry::changes(&problem) {
            page.hint(
                "To try again without doing it twice, run the same command with",
                changes,
            );
        }
        let _ = write!(io::stderr(), "{}", page.finish());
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
        &format!("{message} Run fleetfrog --help to see every command."),
        "Invalid",
        2,
    )
}

fn usage_error_for(command: &str, message: &str) -> ExitCode {
    let command = command.replacen('-', " ", 1);
    diagnostic(
        &format!("{message} Run fleetfrog {command} --help for its options."),
        "Invalid",
        2,
    )
}

fn unknown_command(group: Option<&str>) -> ExitCode {
    let message = match group {
        Some(group) => format!(
            "There's no {group} command with that name. Run fleetfrog {group} --help to see them."
        ),
        None => "There's no command with that name. Run fleetfrog --help to see them all.".into(),
    };
    diagnostic(&message, "Invalid", 2)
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
    let mut result = json!({});
    let mut client = None;
    if include_client {
        let signed_in = match connection::sign_in_status() {
            Ok(signed_in) => signed_in,
            Err(message) => return report_failure(&message),
        };
        result["client"] = match &signed_in {
            Some((hub, source)) => json!({"hub":hub,"source":source}),
            None => Value::Null,
        };
        client = Some(match signed_in {
            Some((hub, source)) => match source {
                "environment" => format!("{hub}, from your environment"),
                _ => hub.to_string(),
            },
            None => "not signed in. Run fleetfrog login <hub-url>".into(),
        });
    }
    if let Some(screen) = Screen::of(&io::stdout()).filter(|_| !json) {
        return crate::commands::status(&screen, client.as_deref());
    }
    result["agent"] = match config::load_agent_config() {
        Ok(None) => Value::Null,
        Ok(Some(pairing)) => {
            let Ok(policy) = policy::load_policy() else {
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

fn finish(answer: Result<Value, String>, command: &str, input: &Value, json: bool) -> ExitCode {
    match answer {
        Err(message) => report_failure(&message),
        Ok(value) => match Screen::of(&io::stdout()).filter(|_| !json) {
            Some(screen) => {
                let text = views::text(command, &value, input, &screen);
                output_status(write!(io::stdout(), "{text}"))
            }
            None => output_line(value),
        },
    }
}

struct Asked {
    command: arguments::Command,
    tail: Vec<String>,
    guessed: bool,
}

fn asked(group: &str, rest: &[String]) -> Option<Asked> {
    let mut commands = arguments::commands();
    let mut take = |name: &str| {
        let at = commands.iter().position(|command| command.name == name)?;
        Some(commands.swap_remove(at))
    };
    let whole = |command, guessed| Asked {
        command,
        tail: rest.to_vec(),
        guessed,
    };
    if group == "guide" {
        return take(group).map(|command| whole(command, false));
    }
    let default = format!("{group}-{}", arguments::default_verb(group));
    let Some(verb) = rest.first().filter(|word| !word.starts_with('-')) else {
        return take(&default).map(|command| whole(command, false));
    };
    if let Some(command) = take(&format!("{group}-{verb}")) {
        return Some(Asked {
            command,
            tail: rest[1..].to_vec(),
            guessed: false,
        });
    }
    take(&format!("{group}-show"))
        .or_else(|| take(&default))
        .filter(|command| !command.positions.is_empty())
        .map(|command| whole(command, true))
}

fn misunderstood(group: &str, message: String) -> String {
    let missing = serde_json::from_str::<Value>(&message)
        .is_ok_and(|problem| problem["reason"] == "NotFound");
    if !missing {
        return message;
    }
    let one = match group {
        "projects" | "problems" => "a project",
        "repos" => "a repo",
        "machines" => "a machine",
        "sessions" => "a session",
        "library" => "a Library item",
        _ => return message,
    };
    json!({"reason":"Invalid","message":format!("That isn't a {group} command or the name of {one}. Run fleetfrog {group} --help to see the commands.")}).to_string()
}

pub fn dispatch(args: Vec<String>, json: bool) -> ExitCode {
    retry::start(json);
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
                group,
                &Value::Null,
                json,
            );
        }
        "ssh" => {
            let name = match rest {
                [name] if !name.is_empty() && !name.starts_with('-') => name,
                [dash, name] if dash == "--" && !name.is_empty() => name,
                _ => return usage_error_for("ssh", "Give one machine name or ID."),
            };
            return match connection::account()
                .and_then(|account| runtime().block_on(ssh::connect(&account, name)))
            {
                Ok(()) => ExitCode::SUCCESS,
                Err(reason) => report_failure(&reason),
            };
        }
        "logout" if rest.is_empty() => {
            return finish(
                runtime().block_on(sign_in::logout()),
                group,
                &Value::Null,
                json,
            );
        }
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
    let Some(Asked {
        command,
        tail,
        guessed,
    }) = asked(group, rest)
    else {
        let known = arguments::commands()
            .iter()
            .any(|command| command.name.split('-').next() == Some(group));
        return unknown_command(known.then_some(group));
    };
    let request = match command.parse(&tail) {
        Ok(parsed) => parsed,
        Err(_) if guessed && tail.get(1).is_some_and(|word| !word.starts_with('-')) => {
            return unknown_command(Some(group));
        }
        Err(msg) => return usage_error_for(&command.name, &msg),
    };
    let account = match connection::account() {
        Ok(account) => account,
        Err(reason) => return report_failure(&reason),
    };
    let (answer, input) = runtime().block_on(async {
        let mut typed = request.input.clone();
        if command.name == "settings-set" {
            typed["changes"] = json!(request.paths);
        }
        let mut request = request;
        let answer = execute(&account, &command, &mut request).await;
        if let Some(session) = request.input.get("session") {
            typed["session"] = session.clone();
        }
        if retry::for_person()
            && command.name == "actions-list"
            && answer
                .as_ref()
                .is_ok_and(|page| page["current"].pointer("/0/machineId").is_some())
        {
            typed["machineNames"] = account.machine_names().await;
        }
        (answer, typed)
    });
    let answer = answer.map_err(|message| {
        if guessed {
            misunderstood(group, message)
        } else {
            message
        }
    });
    finish(answer, &command.name, &input, json)
}

async fn execute(
    account: &connection::Account,
    command: &arguments::Command,
    request: &mut arguments::Request,
) -> Result<Value, String> {
    let name = command.name.as_str();
    if !command.fleet_areas.is_empty() {
        return account.settings(request.clone(), command).await;
    }
    let typed = request.input.clone();
    account.resolve(name, &mut request.input).await?;
    let resolved = request.input.clone();
    let replaced: Vec<(&str, &str)> = command
        .fields
        .iter()
        .filter_map(|field| Some((typed[&field.key].as_str()?, resolved[&field.key].as_str()?)))
        .filter(|(name, id)| name != id)
        .collect();
    let input = &mut request.input;
    if name == "projects-find"
        && ["path", "remote", "jira"]
            .iter()
            .all(|k| input.get(*k).is_none())
    {
        return account.find_here(input).await;
    }
    match name {
        "library-save" => {
            return account
                .save(
                    request.input.clone(),
                    request.paths.clone(),
                    command,
                    replaced,
                )
                .await;
        }
        "library-download" => {
            return account
                .download(request.input.clone(), request.paths.first())
                .await;
        }
        "skills-write" => {
            if let Some(path) = request.paths.first() {
                if input.get("text").is_some() {
                    return Err("Give --text or a file, not both.".into());
                }
                let text = std::fs::read_to_string(path)
                    .map_err(|_| format!("Couldn't read {path} as text."))?;
                input["text"] = json!(text);
            }
        }
        "library-search" | "library-list" if input["sha256"].is_string() => {
            input["sha256"] = json!(library::checksum(input["sha256"].as_str().unwrap())?)
        }
        _ => {}
    }
    if input.get("commandId").is_some() || name == "library-organize" {
        let mut ids = json!({});
        let mut options = Vec::new();
        for field in &command.fields {
            if field.generate
                || (matches!(field.key.as_str(), "revision" | "linkId" | "project")
                    && input.get(&field.key).is_some())
            {
                ids[&field.key] = input[&field.key].clone();
                if field.generate || typed.get(&field.key).is_none() {
                    options.push((field.flag.clone(), &input[&field.key]));
                }
            }
        }
        retry::keep(&ids, options, replaced);
    }
    let result = match account.call(&command.tool, request.input.clone()).await {
        Err(error) if name == "problems-fix" && error.contains("ProblemConflict") => {
            return Err(account
                .closed_problem(&request.input)
                .await
                .map_or(error, |message| {
                    json!({"reason":"ProblemConflict","message":message}).to_string()
                }));
        }
        answer => answer?,
    };
    if name.starts_with("files-") && result["_tag"] == "Failed" {
        return Err(result.to_string());
    }
    if name == "repos-show"
        && result["repositories"] == json!([])
        && result["unfinishedElsewhere"].is_null()
    {
        return Err(select::not_found("repo"));
    }
    if name == "machines-show" && result["machines"] == json!([]) {
        return Err(select::not_found("machine"));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn understood(words: &str) -> Option<(String, Vec<String>, bool)> {
        let words: Vec<String> = words.split(' ').map(str::to_owned).collect();
        asked(&words[0], &words[1..]).map(|asked| (asked.command.name, asked.tail, asked.guessed))
    }

    #[test]
    fn a_name_in_place_of_a_verb_opens_the_thing_it_names() {
        for (typed, command, tail, guessed) in [
            ("projects", "projects-list", &[][..], false),
            ("projects --json", "projects-list", &["--json"], false),
            (
                "projects show Orchard",
                "projects-show",
                &["Orchard"],
                false,
            ),
            ("projects Orchard", "projects-show", &["Orchard"], true),
            ("problems", "problems-list", &[], false),
            ("problems Orchard", "problems-list", &["Orchard"], true),
            ("settings scanning", "settings-list", &["scanning"], true),
            ("machines devbox", "machines-show", &["devbox"], true),
            ("library", "library-search", &[], false),
            ("library search Notes", "library-search", &["Notes"], false),
            ("library Notes", "library-show", &["Notes"], true),
            (
                "library b3b89e25-6563-4ac7-89cf-a38bb35401c4 --version 2",
                "library-show",
                &["b3b89e25-6563-4ac7-89cf-a38bb35401c4", "--version", "2"],
                true,
            ),
        ] {
            let tail = tail.iter().map(|word| word.to_string()).collect();
            assert_eq!(
                understood(typed),
                Some((command.into(), tail, guessed)),
                "{typed}"
            );
        }
        assert_eq!(understood("orchards"), None);
    }
}
