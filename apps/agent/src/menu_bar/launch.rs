use std::path::Path;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader, Lines};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};

use super::messages::{Build, Event};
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

pub async fn open_application(application: &Path, environment: &[String]) -> Result<(), String> {
    let application = application.to_string_lossy();
    let log = launchd_log_path();
    let instance = instance::current().map(|name| format!("{}={name}", instance::VARIABLE));
    let mut options = vec!["-g", "-n", "--stderr", &log];

    for variable in instance.iter().chain(environment) {
        options.extend(["--env", variable]);
    }

    options.push(&application);

    run_tool("/usr/bin/open", "/", &options)
        .await
        .map(drop)
        .map_err(|error| error.message)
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
