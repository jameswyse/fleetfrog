use std::os::fd::AsFd;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use crate::installed_app;
use crate::instance;
use crate::paths;
use crate::process::{CommandFailed, run_tool};

pub enum ServiceError {
    CommandFailed(String),
    FileFailed { path: String, message: String },
}

fn systemd_unit_name() -> String {
    format!("{}.service", instance::named("fleetfrog"))
}

pub(crate) fn launchd_label() -> String {
    instance::named("net.fleetfrog.agent")
}

/// Where this agent's binary is, with symbolic links resolved, as a service starts it.
pub fn agent_executable() -> Result<PathBuf, String> {
    std::env::current_exe()
        .and_then(std::fs::canonicalize)
        .map_err(|error| format!("Cannot tell where the agent is installed: {error}"))
}

/// The command that starts this agent: this binary, with symbolic links resolved.
fn agent_command() -> Result<Vec<String>, ServiceError> {
    let executable = agent_executable().map_err(ServiceError::CommandFailed)?;

    Ok(vec![
        executable.to_string_lossy().into_owned(),
        "agent".into(),
        "run".into(),
    ])
}

fn systemd_unit_path() -> String {
    paths::join(
        &paths::env("XDG_CONFIG_HOME").unwrap_or_else(|| paths::join(&paths::home(), ".config")),
        &format!("systemd/user/{}", systemd_unit_name()),
    )
}

fn login_plist() -> String {
    paths::join(
        &paths::home(),
        &format!("Library/LaunchAgents/{}.plist", launchd_label()),
    )
}

fn manual_plist() -> String {
    paths::join(
        &paths::home(),
        &format!(
            ".config/{}/{}.plist",
            instance::named("fleetfrog"),
            launchd_label()
        ),
    )
}

fn launchd_plist_path() -> String {
    launch_agent().map_or_else(login_plist, |agent| agent.path)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchAgent {
    pub path: String,
    pub start_at_login: bool,
}

pub fn launch_agent() -> Option<LaunchAgent> {
    [(true, login_plist()), (false, manual_plist())]
        .into_iter()
        .find(|(_, path)| Path::new(path).is_file())
        .map(|(start_at_login, path)| LaunchAgent {
            path,
            start_at_login,
        })
}

#[cfg(target_os = "macos")]
pub fn set_start_at_login(on: bool) -> Result<(), String> {
    let _lock = crate::policy::lock_policy().map_err(|error| error.message)?;
    let Some(agent) = launch_agent() else {
        return Err("FleetFrog isn't set up on this Mac yet.".into());
    };
    if agent.start_at_login == on {
        return Ok(());
    }
    let target = if on { login_plist() } else { manual_plist() };
    crate::files::create_private_folder(&paths::dirname(&target))
        .and_then(|()| std::fs::rename(agent.path, target))
        .map_err(|error| format!("Couldn't change Start at login. {error}"))
}

fn quote_systemd_argument(argument: &str) -> String {
    format!(
        "\"{}\"",
        argument.replace('\\', "\\\\").replace('"', "\\\"")
    )
}

pub fn escape_xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The variables the service starts the agent with: the `PATH` it was installed from, so it finds
/// the same Git, and the instance's name, so it reads that instance's files.
fn service_environment(search_path: Option<String>) -> Vec<(&'static str, String)> {
    let mut environment = vec![(
        "PATH",
        search_path.unwrap_or_else(|| std::env::var("PATH").unwrap_or_default()),
    )];

    if let Some(name) = instance::current() {
        environment.push((instance::VARIABLE, name));
    }

    environment
}

fn systemd_unit(command: &[String], search_path: Option<String>) -> String {
    let exec_start: Vec<String> = command
        .iter()
        .map(|argument| quote_systemd_argument(argument))
        .collect();
    let environment: Vec<String> = service_environment(search_path)
        .iter()
        .map(|(name, value)| {
            format!(
                "Environment={}",
                quote_systemd_argument(&format!("{name}={value}"))
            )
        })
        .collect();
    let description = match instance::current() {
        Some(name) => format!("FleetFrog agent ({name})"),
        None => "FleetFrog agent".to_string(),
    };

    format!(
        "[Unit]
Description={description}
After=network-online.target
Wants=network-online.target

[Service]
ExecStart={}
{}
CPUWeight=20
Restart=on-failure
RestartSec=10
# Stopping with SIGTERM lets running actions finish, after which the agent exits with 130.
KillMode=mixed
SuccessExitStatus=130

[Install]
WantedBy=default.target
",
        exec_start.join(" "),
        environment.join("\n")
    )
}

/// Where launchd writes the agent's output on macOS. On Linux the journal keeps it.
pub fn launchd_log_path() -> String {
    paths::join(
        &paths::home(),
        &format!("Library/Logs/{}.log", instance::named("fleetfrog-agent")),
    )
}

/// At this size the launchd log moves to `<log>.1`, replacing the previous one.
const ROTATE_LOG_AT_BYTES: u64 = 1024 * 1024;

/// Rotates the launchd log once it is too big, when this process's output goes there. launchd has
/// no rotation of its own and opens the log once, in append mode, so the agent keeps a copy and
/// empties the file in place, and later lines start again at its beginning.
pub fn rotate_log() {
    if !cfg!(target_os = "macos") {
        return;
    }

    let path = launchd_log_path();
    let Ok(output) = std::io::stderr().as_fd().try_clone_to_owned() else {
        return;
    };
    let output = std::fs::File::from(output);
    let (Ok(open), Ok(stored)) = (output.metadata(), std::fs::metadata(&path)) else {
        return;
    };

    if open.dev() != stored.dev()
        || open.ino() != stored.ino()
        || stored.len() < ROTATE_LOG_AT_BYTES
    {
        return;
    }

    // Losing a rotation only leaves the log longer, which the next line retries.
    if std::fs::copy(&path, format!("{path}.1")).is_ok() {
        let _ = output.set_len(0);
    }
}

fn launchd_definition(command: &[String], search_path: Option<String>) -> String {
    let log_path = escape_xml(&launchd_log_path());
    let label = launchd_label();
    let arguments: Vec<String> = command
        .iter()
        .map(|argument| format!("    <string>{}</string>", escape_xml(argument)))
        .collect();
    let mut environment = service_environment(search_path);
    if paths::env("FLEETFROG_CONFIG_DIR").is_some() || paths::env("XDG_CONFIG_HOME").is_some() {
        environment.push(("FLEETFROG_CONFIG_DIR", crate::config::config_directory()));
    }
    let environment: Vec<String> = environment
        .iter()
        .map(|(name, value)| {
            format!(
                "    <key>{name}</key>\n    <string>{}</string>",
                escape_xml(value)
            )
        })
        .collect();

    let app = command
        .first()
        .and_then(|program| installed_app::around(Path::new(program)))
        .map(|_| {
            format!(
                "\n  <key>AssociatedBundleIdentifiers</key>\n  <string>{}</string>",
                installed_app::identifier()
            )
        })
        .unwrap_or_default();

    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>{app}
  <key>ProgramArguments</key>
  <array>
{}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
{}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>{log_path}</string>
  <key>StandardErrorPath</key>
  <string>{log_path}</string>
</dict>
</plist>
"#,
        arguments.join("\n"),
        environment.join("\n")
    )
}

fn write_file(path: &str, contents: &str) -> Result<(), ServiceError> {
    std::fs::create_dir_all(paths::dirname(path))
        .and_then(|()| crate::files::replace_private(path, contents.as_bytes()))
        .map_err(|error| ServiceError::FileFailed {
            path: path.to_string(),
            message: format!("Error: {error}"),
        })
}

fn remove_file(path: &str) -> Result<(), ServiceError> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(ServiceError::FileFailed {
                path: path.to_string(),
                message: format!("Error: {error}"),
            })
        }
        _ => Ok(()),
    }
}

async fn run(tool: &str, args: &[&str]) -> Result<String, ServiceError> {
    run_tool(tool, &paths::home(), args)
        .await
        .map_err(|error| ServiceError::CommandFailed(error.message))
}

pub fn launchd_domain() -> String {
    // SAFETY: `getuid` has no preconditions.
    format!("gui/{}", unsafe { libc::getuid() })
}

/// Whether this instance's service is installed, whichever binary it starts.
pub fn is_installed() -> bool {
    if cfg!(target_os = "macos") {
        launch_agent().is_some() || Path::new(&login_plist()).is_file()
    } else {
        Path::new(&systemd_unit_path()).exists()
    }
}

pub async fn is_running() -> Result<bool, CommandFailed> {
    if cfg!(target_os = "macos") {
        let service = format!("{}/{}", launchd_domain(), launchd_label());

        return Ok(run("launchctl", &["print", &service])
            .await
            .is_ok_and(|details| details.contains("state = running")));
    }

    let unit = systemd_unit_name();
    let show = ["--user", "show", "--property=ActiveState", "--value", &unit];

    run_tool("systemctl", &paths::home(), &show)
        .await
        .map(|state| state.trim() == "active")
}

pub fn log_location() -> String {
    if cfg!(target_os = "macos") {
        launchd_log_path()
    } else {
        format!("journalctl --user -u {}", systemd_unit_name())
    }
}

/// Installs and starts the agent as a per-user background service. Returns where it was written.
pub async fn install(search_path: Option<String>) -> Result<String, ServiceError> {
    let command = agent_command()?;

    if cfg!(target_os = "macos") {
        let _lock = crate::policy::lock_policy().map_err(|error| ServiceError::FileFailed {
            path: error.path,
            message: error.message,
        })?;
        let plist = launchd_plist_path();

        write_file(&plist, &launchd_definition(&command, search_path))?;
        if plist == login_plist() {
            remove_file(&manual_plist())?;
        }
        let _ = run("launchctl", &["bootout", &launchd_domain(), &plist]).await;
        run("launchctl", &["bootstrap", &launchd_domain(), &plist]).await?;

        return Ok(plist);
    }

    let unit = systemd_unit_path();

    write_file(&unit, &systemd_unit(&command, search_path))?;
    run("systemctl", &["--user", "daemon-reload"]).await?;
    run("systemctl", &["--user", "enable", &systemd_unit_name()]).await?;
    // Picks up a changed unit when the service was already running.
    run("systemctl", &["--user", "restart", &systemd_unit_name()]).await?;

    Ok(unit)
}

#[cfg(target_os = "macos")]
pub fn app_definition(search_path: String) -> Result<String, ServiceError> {
    Ok(launchd_definition(&agent_command()?, Some(search_path)))
}

#[cfg(target_os = "macos")]
pub fn register_app(search_path: String) -> Result<(), ServiceError> {
    if is_installed() {
        return Err(ServiceError::CommandFailed(
            "FleetFrog is already installed.".into(),
        ));
    }
    write_file(&login_plist(), &app_definition(search_path)?)
}

#[cfg(target_os = "macos")]
pub async fn start() -> Result<(), String> {
    let Some(agent) = launch_agent() else {
        return Err("FleetFrog isn't set up on this Mac yet.".into());
    };
    let service = format!("{}/{}", launchd_domain(), launchd_label());

    let _ = run("launchctl", &["bootstrap", &launchd_domain(), &agent.path]).await;
    run_tool("launchctl", &paths::home(), &["kickstart", &service])
        .await
        .map(drop)
        .map_err(|error| error.message)
}

pub fn forget_removed_app(program: &Path) {
    let plist = launchd_plist_path();
    let argument = format!(
        "<string>{}</string>",
        escape_xml(&program.to_string_lossy())
    );

    if std::fs::read_to_string(&plist).is_ok_and(|current| current.contains(&argument)) {
        let _ = remove_file(&plist);
        #[cfg(target_os = "macos")]
        let _ = crate::app_settings::remove_link(program);
    }
}

pub async fn uninstall() -> Result<String, ServiceError> {
    if cfg!(target_os = "macos") {
        #[cfg(target_os = "macos")]
        let _update =
            crate::app_settings::guard_uninstall().map_err(ServiceError::CommandFailed)?;
        let plist = launchd_plist_path();

        let _ = run("launchctl", &["bootout", &launchd_domain(), &plist]).await;
        remove_file(&login_plist())?;
        remove_file(&manual_plist())?;
        crate::menu_bar::uninstall()
            .await
            .map_err(|error| ServiceError::FileFailed {
                path: "FleetFrog.app".into(),
                message: format!("Error: {error}"),
            })?;

        return Ok(plist);
    }

    let unit = systemd_unit_path();

    let _ = run(
        "systemctl",
        &["--user", "disable", "--now", &systemd_unit_name()],
    )
    .await;
    remove_file(&unit)?;
    run("systemctl", &["--user", "daemon-reload"]).await?;

    Ok(unit)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn only_an_agent_inside_an_app_names_the_app_in_its_launch_agent() {
        let plist = |program: &str| {
            launchd_definition(&[program.into(), "agent".into(), "run".into()], None)
        };

        assert!(
            plist("/Applications/FleetFrog.app/Contents/MacOS/FleetFrog")
                .contains("<key>AssociatedBundleIdentifiers</key>\n  <string>net.fleetfrog.app")
        );
        assert!(!plist("/Users/kermit/.local/bin/fleetfrog").contains("AssociatedBundle"));
    }
}
