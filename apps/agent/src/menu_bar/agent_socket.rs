use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::net::{UnixListener, UnixStream};

use super::MenuBar;
use super::launch::{
    Connection, LONGEST_START, OPENED_BY_AGENT, TOOK_TOO_LONG, open_application, read_started,
};
use super::messages::Build;
use crate::config::config_directory;

const ACCEPT_AGAIN_AFTER: Duration = Duration::from_secs(1);
const LONGEST_INTRODUCTION: Duration = Duration::from_secs(5);

pub fn path() -> PathBuf {
    PathBuf::from(config_directory()).join("app.sock")
}

pub struct AgentSocket {
    listener: UnixListener,
    application: PathBuf,
    build: Build,
}

impl AgentSocket {
    pub async fn bind(path: &Path, application: &Path) -> Result<Self, String> {
        if UnixStream::connect(path).await.is_ok() {
            return Err("Another agent is already running".into());
        }

        match std::fs::remove_file(path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                return Err(error.to_string());
            }
            _ => {}
        }

        Ok(Self {
            listener: UnixListener::bind(path).map_err(|error| error.to_string())?,
            application: application.into(),
            build: Build::of(application),
        })
    }

    pub async fn connect(
        &self,
        menu_bar: &MenuBar,
        opens_after: Duration,
    ) -> Result<Connection, String> {
        let mut state = menu_bar.subscribe();
        let open = async {
            tokio::time::sleep(opens_after).await;
            let _ = state.wait_for(|state| state.settings.runs()).await;

            let environment = [
                format!("FLEETFROG_CONFIG_DIR={}", config_directory()),
                format!("{OPENED_BY_AGENT}=1"),
            ];

            open_application(&self.application, &environment, &[]).await?;
            tokio::time::sleep(LONGEST_START).await;
            Err(TOOK_TOO_LONG.into())
        };

        tokio::select! {
            connection = self.accept() => Ok(connection),
            failed = open => failed,
        }
    }

    async fn next(&self) -> UnixStream {
        loop {
            match self.listener.accept().await {
                Ok((stream, _)) => return stream,
                Err(_) => tokio::time::sleep(ACCEPT_AGAIN_AFTER).await,
            }
        }
    }

    async fn accept(&self) -> Connection {
        loop {
            let stream = self.next().await;

            if let Ok(Ok((connection, build))) =
                tokio::time::timeout(LONGEST_INTRODUCTION, read_started(stream)).await
                && build == self.build
            {
                return connection;
            }
        }
    }

    pub async fn turn_others_away(&self) -> Infallible {
        loop {
            self.next().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;
    use crate::menu_bar::messages::Event;
    use crate::test_support::Sandbox;

    fn in_a_short_folder() -> (Sandbox, PathBuf) {
        let path = std::env::temp_dir().join(format!("{}.sock", crate::random_suffix()));

        (Sandbox::new(), path)
    }

    async fn introduce(path: &Path, build: Build) -> UnixStream {
        let mut stream = UnixStream::connect(path).await.unwrap();
        let line = serde_json::to_string(&Event::Started(build)).unwrap();

        stream
            .write_all(format!("{line}\n").as_bytes())
            .await
            .unwrap();
        stream
    }

    #[tokio::test]
    async fn only_the_app_the_agent_belongs_to_is_let_in() {
        let (home, path) = in_a_short_folder();
        let application = PathBuf::from(home.path("FleetFrog.app"));
        let other = PathBuf::from(home.path("Other.app"));

        std::fs::create_dir(&application).unwrap();
        std::fs::create_dir(&other).unwrap();

        let socket = AgentSocket::bind(&path, &application).await.unwrap();
        let build = Build::of(&application);
        let earlier = Build {
            version: "0.0.1".into(),
            ..build.clone()
        };
        let mut moved = introduce(&path, Build::of(&other)).await;
        let mut outdated = introduce(&path, earlier).await;
        let _own = introduce(&path, build).await;

        socket.accept().await;

        for refused in [&mut moved, &mut outdated] {
            let read = tokio::time::timeout(LONGEST_INTRODUCTION, refused.read(&mut [0; 1])).await;

            assert!(!matches!(read.unwrap(), Ok(1..)));
        }

        std::fs::remove_file(path).unwrap();
    }

    async fn until_programs_other_tests_start_close_it(path: &Path) {
        while UnixStream::connect(path).await.is_ok() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[tokio::test]
    async fn a_leftover_socket_is_replaced_and_a_running_agents_is_left_alone() {
        let (home, path) = in_a_short_folder();
        let application = PathBuf::from(home.path("FleetFrog.app"));

        drop(AgentSocket::bind(&path, &application).await.unwrap());
        assert!(path.exists());
        until_programs_other_tests_start_close_it(&path).await;

        let running = AgentSocket::bind(&path, &application).await.unwrap();

        assert!(AgentSocket::bind(&path, &application).await.is_err());
        drop(running);
        std::fs::remove_file(path).unwrap();
    }
}
