use std::fs::DirBuilder;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader, Lines};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{UnixListener, UnixStream};

use super::messages::{Build, Event};
use crate::cancel::Cancel;
use crate::instance;
use crate::process::run_tool;
use crate::service::launchd_log_path;

pub const LONGEST_START: Duration = Duration::from_secs(30);
pub const OPENED_BY_AGENT: &str = "FLEETFROG_OPENED_BY_AGENT";
pub const TOOK_TOO_LONG: &str = "It took too long to start";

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

pub async fn open_application(
    application: &Path,
    environment: &[String],
    arguments: &[&str],
) -> Result<(), String> {
    let application = application.to_string_lossy();
    let log = launchd_log_path();
    let instance = instance::current().map(|name| format!("{}={name}", instance::VARIABLE));
    let mut options = vec!["-g", "-n", "--stderr", &log];

    for variable in instance.iter().chain(environment) {
        options.extend(["--env", variable]);
    }

    options.push(&application);

    if !arguments.is_empty() {
        options.push("--args");
        options.extend(arguments);
    }

    run_tool("/usr/bin/open", "/", &options)
        .await
        .map(drop)
        .map_err(|error| error.message)
}

pub async fn open(application: &Path, stopping: &Cancel) -> Result<Option<Connection>, String> {
    let folder = Folder::with_room_for_a_socket_path(&crate::random_suffix())
        .map_err(|error| error.to_string())?;
    let socket = folder.0.join("socket");
    let listener = UnixListener::bind(&socket).map_err(|error| error.to_string())?;

    open_application(application, &[], &["menu-bar", &socket.to_string_lossy()]).await?;

    match stopping
        .unless_cancelled(tokio::time::timeout(LONGEST_START, accept(&listener)))
        .await
    {
        None => Ok(None),
        Some(Err(_)) => Err(TOOK_TOO_LONG.into()),
        Some(Ok(connection)) => connection.map(Some),
    }
}

async fn accept(listener: &UnixListener) -> Result<Connection, String> {
    let (stream, _) = listener.accept().await.map_err(|error| error.to_string())?;

    read_started(stream).await.map(|(connection, _)| connection)
}

pub async fn read_started(stream: UnixStream) -> Result<(Connection, Build), String> {
    let mut connection = Connection::from(stream);
    let first = connection
        .events
        .next_line()
        .await
        .map_err(|error| error.to_string())?
        .ok_or("It couldn't start")?;

    match serde_json::from_str(&first) {
        Ok(Event::Started(build)) => Ok((connection, build)),
        _ => Err("It didn't say that it started".into()),
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    #[test]
    fn only_the_agents_user_can_reach_the_socket() {
        let folder = Folder::with_room_for_a_socket_path(&crate::random_suffix()).unwrap();
        let mode = folder.0.metadata().unwrap().permissions().mode();

        assert_eq!(mode & 0o777, 0o700);
    }
}
