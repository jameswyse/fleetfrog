use std::fs::{self, File};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::{DOWNLOAD_PREFIX, Download};
use crate::audit::{self, AuditEntry};
use crate::config;
use crate::core_protocol::CoreRequest;
use crate::files::replace_private;
use crate::hub::rpc::HubClient;
use crate::version::AGENT_VERSION;
use crate::{log, service, sha256_hex};

const STEADY: Duration = Duration::from_secs(120);

#[derive(Serialize, Deserialize)]
struct Trial {
    executable: PathBuf,
    inode: u64,
    previous: String,
    version: String,
    suffix: String,
    checksum: String,
    started: bool,
}

fn record() -> String {
    format!("{}/agent-update.json", config::config_directory())
}

fn lock() -> io::Result<File> {
    let directory = File::open(config::config_directory())?;
    directory.try_lock()?;
    Ok(directory)
}

fn rollback_message() -> String {
    format!(
        "The update ended before the new agent stayed connected for two minutes. Kept {AGENT_VERSION}."
    )
}

impl Trial {
    fn load() -> io::Result<Option<Self>> {
        match fs::read(record()) {
            Ok(data) => Ok(Some(serde_json::from_slice(&data)?)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn save(&self, directory: &File) -> io::Result<()> {
        replace_private(&record(), &serde_json::to_vec(self)?)?;
        directory.sync_all()
    }

    fn download(&self) -> io::Result<PathBuf> {
        if self.suffix.len() != 16 || !self.suffix.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(self
            .executable
            .with_file_name(format!("{DOWNLOAD_PREFIX}{}", self.suffix)))
    }

    fn verify(&self) -> io::Result<PathBuf> {
        let path = self.download()?;
        if !path.symlink_metadata()?.is_file()
            || sha256_hex(&fs::read(&path)?) != self.checksum
            || self.executable.symlink_metadata()?.ino() != self.inode
        {
            return Err(io::Error::other("The agent changed during the update."));
        }
        Ok(path)
    }

    fn promote(&self) -> io::Result<()> {
        let download = self.verify()?;
        fs::rename(download, &self.executable)?;
        File::open(self.executable.parent().unwrap())?.sync_all()
    }

    fn commit(&self) -> io::Result<()> {
        self.promote()?;
        audit::write(AuditEntry::AgentUpdated {
            previous_version: self.previous.clone(),
            version: self.version.clone(),
        });
        let _ = fs::remove_file(record());
        Ok(())
    }
}

pub(super) fn pending(executable: &Path, version: &str) -> Result<bool, String> {
    let Some(previous) = Trial::load().map_err(|error| error.to_string())? else {
        return Ok(false);
    };
    Ok(!previous.started
        && previous.previous == AGENT_VERSION
        && previous.executable == executable
        && previous.version == version
        && previous.verify().is_ok())
}

pub(super) fn stage(
    mut downloaded: Download,
    executable: &Path,
    version: &str,
    checksum: String,
) -> Result<(), String> {
    let directory = lock().map_err(|_| "An agent update is already in progress.")?;
    let failed = |error| format!("Could not prepare the agent update: {error}.");
    if let Some(previous) = Trial::load().map_err(failed)?
        && previous.previous == AGENT_VERSION
        && previous.executable == executable
        && !previous.started
        && previous.verify().is_ok()
    {
        return Err("Restart the agent to finish its pending update.".into());
    }
    let trial = Trial {
        executable: executable.into(),
        inode: executable.metadata().map_err(failed)?.ino(),
        previous: AGENT_VERSION.into(),
        version: version.into(),
        suffix: downloaded.suffix.clone(),
        checksum,
        started: false,
    };
    trial.save(&directory).map_err(failed)?;
    downloaded.retained = true;
    Ok(())
}

#[derive(Default)]
pub struct Recovery {
    pub installed: Option<PathBuf>,
    testing: Mutex<Option<(Trial, File)>>,
    failed: Mutex<Option<(String, String)>>,
}

impl Recovery {
    pub fn start() -> io::Result<Self> {
        if !Path::new(&record()).try_exists()? {
            return Ok(Self::default());
        }
        let directory = lock()?;
        let Some(mut trial) = Trial::load()? else {
            return Ok(Self::default());
        };
        let executable = service::agent_executable().map_err(io::Error::other)?;
        if trial.version == AGENT_VERSION && executable == trial.download()? && trial.started {
            return Ok(Self {
                installed: Some(trial.executable.clone()),
                testing: Mutex::new(Some((trial, directory))),
                ..Self::default()
            });
        }
        if executable != trial.executable || trial.previous != AGENT_VERSION {
            return Ok(Self::default());
        }
        if !trial.started
            && fs::metadata(record())?
                .modified()?
                .elapsed()
                .is_ok_and(|age| age.as_secs_f64() < crate::machine::uptime_seconds())
        {
            trial.started = true;
            trial.save(&directory)?;
            match trial.verify() {
                Ok(download) => {
                    let error = Command::new(download).args(["agent", "run"]).exec();
                    log::error("Could not start the new agent", error);
                }
                Err(error) => log::warning("Could not verify the new agent", error),
            }
        }
        let _ = fs::remove_file(trial.download()?);
        log::warning_only(&rollback_message());
        Ok(Self {
            failed: Mutex::new(Some((trial.version, trial.suffix))),
            ..Self::default()
        })
    }

    pub async fn report(&self, client: &HubClient) {
        let Some((version, suffix)) = self.failed.lock().unwrap().clone() else {
            return;
        };
        let Ok(answer) = client.call(CoreRequest::TargetVersion(())).await else {
            return;
        };
        if super::release_version(&answer) == Some(version.as_str()) {
            let failure = CoreRequest::ReportUpdateFailure {
                message: rollback_message(),
                rolled_back: Some(true),
                version,
            };
            if client.call(failure).await.is_err() {
                return;
            }
        }
        if let Ok(_directory) = lock()
            && let Ok(Some(current)) = Trial::load()
            && current.suffix == suffix
        {
            let _ = fs::remove_file(record());
        }
        self.failed.lock().unwrap().take();
    }

    pub fn running_executable(&self) -> io::Result<PathBuf> {
        if let Some((trial, _)) = self.testing.lock().unwrap().as_ref() {
            return trial.download();
        }
        self.installed
            .clone()
            .map_or_else(std::env::current_exe, Ok)
    }

    pub async fn timeout(&self) -> Option<PathBuf> {
        let installed = self.installed.as_ref()?;
        tokio::time::sleep(Duration::from_secs(600)).await;
        self.testing.lock().unwrap().take()?;
        Some(installed.clone())
    }

    pub fn heartbeat(&self, connected: Option<Duration>) -> Option<PathBuf> {
        if connected.is_some_and(|elapsed| elapsed >= STEADY)
            && let Some((trial, _directory)) = self.testing.lock().unwrap().take()
        {
            match trial.commit() {
                Ok(()) => log::info("Installed the updated agent"),
                Err(error) => {
                    log::error("Could not finish the agent update", error);
                    return self.installed.clone();
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    fn trial(home: &Sandbox) -> Trial {
        let executable = PathBuf::from(home.path("fleetfrog"));
        fs::write(&executable, "working").unwrap();
        let mut download = Download::write(executable.parent().unwrap(), b"replacement").unwrap();
        download.retained = true;
        Trial {
            inode: executable.metadata().unwrap().ino(),
            executable,
            previous: "1.0.0".into(),
            version: "2.0.0".into(),
            suffix: download.suffix.clone(),
            checksum: sha256_hex(b"replacement"),
            started: true,
        }
    }

    #[test]
    fn a_trial_needs_two_minutes_on_a_configured_connection() {
        if std::env::var_os("FLEETFROG_TEST_TRIAL").is_none() {
            let home = Sandbox::new();
            let status = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", std::thread::current().name().unwrap()])
                .env_clear()
                .env("HOME", home.path(""))
                .env("FLEETFROG_CONFIG_DIR", home.path(""))
                .env("FLEETFROG_INSTANCE", "dev")
                .env("FLEETFROG_TEST_TRIAL", "1")
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }

        let home = Sandbox::new();
        let directory = PathBuf::from(home.path(""));
        let executable = directory.join("fleetfrog");
        fs::write(&executable, "working").unwrap();
        let download = Download::write(&directory, b"new").unwrap();
        stage(download, &executable, "99.0.0", sha256_hex(b"new")).unwrap();
        assert!(pending(&executable, "99.0.0").unwrap());
        let trial = Trial::load().unwrap().unwrap();
        let staged = trial.download().unwrap();
        assert!(!trial.started);
        let recovery = Recovery {
            installed: Some(executable.clone()),
            testing: Mutex::new(Some((trial, lock().unwrap()))),
            ..Recovery::default()
        };
        assert_eq!(recovery.running_executable().unwrap(), staged);
        assert_eq!(recovery.heartbeat(None), None);
        assert_eq!(recovery.heartbeat(Some(Duration::from_secs(119))), None);
        assert_eq!(fs::read(&executable).unwrap(), b"working");
        assert_eq!(recovery.heartbeat(Some(Duration::from_secs(120))), None);
        assert_eq!(recovery.running_executable().unwrap(), executable);
        assert_eq!(fs::read(&executable).unwrap(), b"new");
        assert!(Trial::load().unwrap().is_none());
        assert!(recovery.testing.lock().unwrap().is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_stalled_heartbeat_cannot_prevent_rollback_or_promote_late() {
        let home = Sandbox::new();
        let trial = trial(&home);
        let executable = trial.executable.clone();
        let recovery = Recovery {
            installed: Some(executable.clone()),
            testing: Mutex::new(Some((trial, File::open(home.path("")).unwrap()))),
            ..Recovery::default()
        };
        let start = tokio::time::Instant::now();
        assert_eq!(recovery.timeout().await, Some(executable.clone()));
        assert_eq!(start.elapsed(), Duration::from_secs(600));
        assert_eq!(recovery.heartbeat(Some(STEADY)), None);
        assert_eq!(fs::read(executable).unwrap(), b"working");
    }

    #[test]
    fn only_a_verified_replacement_can_take_the_service_path() {
        let home = Sandbox::new();
        let trial = trial(&home);
        let path = trial.download().unwrap();
        fs::write(&path, "partial").unwrap();
        assert!(trial.promote().is_err());
        assert_eq!(fs::read(&trial.executable).unwrap(), b"working");
        fs::write(&path, "replacement").unwrap();
        trial.promote().unwrap();
        assert_eq!(fs::read(&trial.executable).unwrap(), b"replacement");
        assert!(!path.exists());
    }

    #[test]
    fn finishing_an_update_leaves_a_later_installation_alone() {
        let home = Sandbox::new();
        let trial = trial(&home);
        fs::write(home.path("other"), "later").unwrap();
        fs::rename(home.path("other"), &trial.executable).unwrap();
        let executable = trial.executable.clone();
        let recovery = Recovery {
            installed: Some(executable.clone()),
            testing: Mutex::new(Some((trial, File::open(home.path("")).unwrap()))),
            ..Recovery::default()
        };
        assert_eq!(recovery.heartbeat(Some(STEADY)), Some(executable.clone()));
        assert_eq!(fs::read(&executable).unwrap(), b"later");
    }
}
