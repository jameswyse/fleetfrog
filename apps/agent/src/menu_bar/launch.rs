use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader, Lines};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};

use super::messages::Event;
use crate::instance;
use crate::process::{Cancel, run_tool};
use crate::service::{escape_xml, launchd_domain, launchd_log_path};

const LONGEST_START: Duration = Duration::from_secs(30);

pub struct Connection {
    pub events: Lines<BufReader<OwnedReadHalf>>,
    pub input: OwnedWriteHalf,
}

impl From<UnixStream> for Connection {
    fn from(stream: UnixStream) -> Self {
        let (events, input) = stream.into_split();

        Self {
            events: BufReader::new(events).lines(),
            input,
        }
    }
}

struct Folder(PathBuf);

impl Folder {
    fn with_room_for_a_socket_path(suffix: &str) -> std::io::Result<Self> {
        let path = std::env::temp_dir().join(format!("fleetfrog-{suffix}"));

        DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub async fn launch_outside_agent_limits(
    program: &[String],
    stopping: &Cancel,
) -> Result<Option<Connection>, String> {
    let suffix = crate::random_suffix();
    let label = format!("{}.{suffix}", instance::named("net.fleetfrog.menu-bar"));
    let folder = Folder::with_room_for_a_socket_path(&suffix).map_err(|error| error.to_string())?;
    let definition = folder.0.join("job.plist");
    let socket = folder.0.join("socket");

    std::fs::write(&definition, interactive_job(&label, program, &socket))
        .map_err(|error| error.to_string())?;
    launchctl(&[
        "bootstrap",
        &launchd_domain(),
        &definition.to_string_lossy(),
    ])
    .await?;

    let started = stopping
        .unless_cancelled(tokio::time::timeout(LONGEST_START, connect(&socket)))
        .await;
    let unloaded = launchctl(&["bootout", &format!("{}/{label}", launchd_domain())]).await;

    match started {
        None => Ok(None),
        Some(Err(_)) => Err("It took too long to start".into()),
        Some(Ok(connection)) => {
            let connection = connection?;

            unloaded?;
            Ok(Some(connection))
        }
    }
}

async fn connect(socket: &Path) -> Result<Connection, String> {
    let stream = UnixStream::connect(socket)
        .await
        .map_err(|error| error.to_string())?;
    let mut connection = Connection::from(stream);
    let first = connection
        .events
        .next_line()
        .await
        .map_err(|error| error.to_string())?
        .ok_or("It couldn't start")?;

    match serde_json::from_str(&first) {
        Ok(Event::Started) => Ok(connection),
        _ => Err("It didn't say that it started".into()),
    }
}

async fn launchctl(arguments: &[&str]) -> Result<String, String> {
    run_tool("launchctl", "/", arguments)
        .await
        .map_err(|error| error.message)
}

fn interactive_job(label: &str, program: &[String], socket: &Path) -> String {
    let arguments: String = program
        .iter()
        .map(|argument| format!("<string>{}</string>", escape_xml(argument)))
        .collect();
    let environment = instance::current().map_or_else(String::new, |name| {
        format!(
            "<key>EnvironmentVariables</key><dict><key>{}</key><string>{}</string></dict>",
            instance::VARIABLE,
            escape_xml(&name)
        )
    });

    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{label}</string>
  <key>ProgramArguments</key>
  <array>{arguments}</array>
  {environment}
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>inetdCompatibility</key>
  <dict><key>Wait</key><false/></dict>
  <key>Sockets</key>
  <dict>
    <key>Agent</key>
    <dict>
      <key>SockPathName</key>
      <string>{}</string>
      <key>SockPathMode</key>
      <integer>384</integer>
    </dict>
  </dict>
  <key>StandardErrorPath</key>
  <string>{}</string>
</dict>
</plist>
"#,
        escape_xml(&socket.to_string_lossy()),
        escape_xml(&launchd_log_path()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(source: &str) -> Vec<String> {
        ["/bin/sh", "-c", source].map(String::from).to_vec()
    }

    #[tokio::test]
    async fn the_menu_answers_clicks_at_the_priority_of_an_app() {
        const LAUNCHD_BACKGROUND_PRIORITY: i32 = 20;

        let program = script(r#"echo '"Started"'; ps -o pri= -p $$; read -r line; echo "$line""#);
        let mut menu = launch_outside_agent_limits(&program, &Cancel::new())
            .await
            .unwrap()
            .unwrap();
        let priority: i32 = menu
            .events
            .next_line()
            .await
            .unwrap()
            .unwrap()
            .trim()
            .parse()
            .unwrap();

        assert!(priority > LAUNCHD_BACKGROUND_PRIORITY, "{priority}");

        tokio::io::AsyncWriteExt::write_all(&mut menu.input, b"still connected\n")
            .await
            .unwrap();
        assert_eq!(
            menu.events.next_line().await.unwrap().as_deref(),
            Some("still connected")
        );
    }

    #[tokio::test]
    async fn a_menu_that_cannot_start_is_reported() {
        let missing = ["/nonexistent/fleetfrog".to_string()];
        let launched = launch_outside_agent_limits(&missing, &Cancel::new()).await;

        assert_eq!(launched.err().as_deref(), Some("It couldn't start"));
    }
}
