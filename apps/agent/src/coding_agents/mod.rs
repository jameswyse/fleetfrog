mod programs;
mod running;

pub use running::running_count;

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::process::Command;
use tokio::sync::watch;

use crate::hub::rpc::HubClient;
use crate::installed_programs::{self, PATIENCE, Patience, is_version, program_folders};
use crate::log;
use crate::process::Cancel;
use crate::protocol::{AgentRequest, CodingAgentProgram, HistoryTool};
use crate::silent_drives::ask;

use programs::{Found, Program};

const CHECK_INTERVAL: Duration = Duration::from_secs(10 * 60);
const SHARED_BY_EVERY_GROK_INSTALLER: &str = ", public ";
const PLACES: &str = "A folder with a coding agent";

#[derive(Clone)]
struct Answer {
    program: Program,
    version: String,
}

#[derive(Clone, Default)]
pub struct AnsweredVersions(Arc<Mutex<HashMap<HistoryTool, Answer>>>);

fn parse_version(output: &[u8]) -> Option<String> {
    let printed = std::str::from_utf8(output).ok()?;

    printed
        .split_once(SHARED_BY_EVERY_GROK_INSTALLER)
        .map_or(printed, |(_, version)| version)
        .split_whitespace()
        .map(|word| word.trim_start_matches('v').trim_end_matches(')'))
        .find(|word| is_version(word))
        .map(String::from)
}

async fn ask_in_empty_home(
    program: &Path,
    patience: Patience,
    stop: &Cancel,
) -> io::Result<Option<String>> {
    let home = std::env::temp_dir().join(format!("fleetfrog-{}", crate::random_suffix()));

    std::fs::create_dir(&home)?;

    let answered = installed_programs::run(
        Command::new(program)
            .arg("--version")
            .env_clear()
            .env("HOME", &home)
            .env("TMPDIR", &home)
            .env("PATH", "/usr/bin:/bin")
            .env("LC_ALL", "C")
            .current_dir(&home),
        patience,
        stop,
    )
    .await;

    if let Err(error) = std::fs::remove_dir_all(&home) {
        log::warning(&format!("Could not delete {}", home.display()), error);
    }

    answered.map(|output| {
        output
            .status
            .success()
            .then(|| parse_version(&output.stdout))
            .flatten()
    })
}

impl AnsweredVersions {
    async fn version(&self, tool: HistoryTool, program: Program, stop: &Cancel) -> Option<String> {
        let known = self.0.lock().unwrap().get(&tool).cloned();

        if let Some(answer) = known
            && answer.program == program
        {
            return Some(answer.version);
        }

        let version = ask_in_empty_home(&program.path, PATIENCE, stop)
            .await
            .ok()
            .flatten()?;

        self.0.lock().unwrap().insert(
            tool,
            Answer {
                program,
                version: version.clone(),
            },
        );
        Some(version)
    }
}

async fn check(answered: &AnsweredVersions, stop: &Cancel) -> Option<Vec<CodingAgentProgram>> {
    let found = ask(PLACES, || {
        let folders = program_folders();
        let home = PathBuf::from(crate::paths::home());

        HistoryTool::ALL
            .iter()
            .map(|tool| (*tool, programs::find(*tool, &folders, &home)))
            .collect::<Vec<_>>()
    })
    .await
    .ok()?;
    let mut programs = Vec::new();

    for (tool, found) in found {
        let version = match found {
            Found::Nothing => {
                programs.push(CodingAgentProgram::NotInstalled { tool });
                continue;
            }
            Found::Version(version) => Some(version),
            Found::Unversioned => None,
            Found::Answers(program) => answered.version(tool, program, stop).await,
        };

        programs.push(CodingAgentProgram::Installed { tool, version });
    }

    (!stop.is_cancelled()).then_some(programs)
}

async fn follow(client: &HubClient, answered: &AnsweredVersions, stop: &Cancel) {
    let mut reported = None;

    loop {
        let programs = check(answered, stop).await;

        if programs.is_some() && programs != reported {
            let request = AgentRequest::ReportCodingAgents {
                programs: programs.clone().unwrap_or_default(),
            };

            match stop.unless_cancelled(client.call(request)).await {
                None => return,
                Some(Ok(_)) => reported = programs,
                Some(Err(error)) => log::warning("Could not report the coding agents", error),
            }
        }

        if stop
            .unless_cancelled(tokio::time::sleep(CHECK_INTERVAL))
            .await
            .is_none()
        {
            return;
        }
    }
}

pub async fn report(
    client: Arc<HubClient>,
    mut recorded: watch::Receiver<bool>,
    answered: AnsweredVersions,
    stop: Cancel,
) {
    let supported = stop
        .unless_cancelled(recorded.wait_for(|recorded| *recorded))
        .await
        .is_some_and(|supported| supported.is_ok());

    if supported {
        follow(&client, &answered, &stop).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    fn fake_opencode(home: &Sandbox, script: &str) -> Program {
        let source = home.path("opencode.sh");
        let program = home.path("opencode");

        std::fs::write(&source, format!("#!/bin/sh\n{script}\n")).unwrap();

        let written_by_a_process_that_has_exited = std::process::Command::new("install")
            .args(["-m", "755", &source, &program])
            .status()
            .unwrap();

        assert!(written_by_a_process_that_has_exited.success());
        Program::at(Path::new(&program)).unwrap()
    }

    async fn version(answered: &AnsweredVersions, program: Program) -> Option<String> {
        answered
            .version(HistoryTool::Opencode, program, &Cancel::new())
            .await
    }

    #[tokio::test]
    async fn a_program_is_asked_once_in_a_home_that_goes_when_it_has_answered() {
        let home = Sandbox::new();
        let homes = home.path("homes");
        let answers = |version: &str| {
            fake_opencode(
                &home,
                &format!(
                    "echo \"$HOME\" >> '{homes}'\nmkdir -p \"$HOME/.cache\"\ntouch \"$HOME/.cache/log\"\necho 'opencode v{version}'"
                ),
            )
        };
        let answered = AnsweredVersions::default();
        let first = answers("2.6.7");

        for _ in 0..2 {
            assert_eq!(
                version(&answered, first.clone()).await.as_deref(),
                Some("2.6.7")
            );
        }

        let updated = answers("2.6.10");
        assert_eq!(version(&answered, updated).await.as_deref(), Some("2.6.10"));

        let asked_in = std::fs::read_to_string(&homes).unwrap();
        let asked_in: Vec<&str> = asked_in.lines().collect();

        assert_eq!(asked_in.len(), 2, "{asked_in:?}");
        for temporary in asked_in {
            assert_ne!(temporary, crate::paths::home());
            assert!(!Path::new(temporary).exists(), "{temporary}");
        }
    }

    #[tokio::test]
    async fn a_program_that_did_not_answer_is_asked_again() {
        let home = Sandbox::new();
        let asked = home.path("asked");
        let program = fake_opencode(
            &home,
            &format!("[ -e '{asked}' ] || {{ touch '{asked}'; kill -9 $$; }}\necho 2.6.7"),
        );
        let answered = AnsweredVersions::default();

        assert_eq!(version(&answered, program.clone()).await, None);
        assert_eq!(version(&answered, program).await.as_deref(), Some("2.6.7"));
    }

    #[tokio::test]
    async fn a_program_stopped_with_the_agent_is_asked_again() {
        let home = Sandbox::new();
        let program = fake_opencode(&home, "echo 2.6.7");
        let answered = AnsweredVersions::default();
        let stopped = Cancel::new();

        stopped.cancel();
        assert_eq!(
            answered
                .version(HistoryTool::Opencode, program.clone(), &stopped)
                .await,
            None
        );
        assert_eq!(version(&answered, program).await.as_deref(), Some("2.6.7"));
    }

    #[test]
    fn finds_the_version_in_what_each_program_prints() {
        for (printed, version) in [
            ("2.1.358 (Claude Code)\n", Some("2.1.358")),
            ("opencode v2.6.7\n", Some("2.6.7")),
            (
                "grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]\n",
                Some("1.0.116"),
            ),
            ("grok 1.0.116 (d45bc0d81417)\n", Some("1.0.116")),
            ("1.6.4\n", Some("1.6.4")),
            ("Sign in to continue\n", None),
        ] {
            assert_eq!(parse_version(printed.as_bytes()).as_deref(), version);
        }
    }
}
