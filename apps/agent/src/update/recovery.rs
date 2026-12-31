use std::fs::{self, File};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::{Download, Staged};
use crate::audit::{self, AuditEntry};
use crate::config;
use crate::files::replace_private;
use crate::hub::rpc::HubClient;
use crate::installed_app;
use crate::protocol::AgentRequest;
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

    fn staged(&self) -> io::Result<Staged> {
        if self.suffix.len() != 16 || !self.suffix.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(Staged::new(&self.executable, &self.suffix))
    }

    fn verify(&self) -> io::Result<Staged> {
        let staged = self.staged()?;
        if !staged.program.symlink_metadata()?.is_file()
            || sha256_hex(&fs::read(&staged.program)?) != self.checksum
            || self.executable.symlink_metadata()?.ino() != self.inode
        {
            return Err(io::Error::other("The agent changed during the update."));
        }
        Ok(staged)
    }

    fn commit(&self) -> io::Result<()> {
        let staged = self.verify()?;
        staged.promote()?;
        audit::write(AuditEntry::AgentUpdated {
            previous_version: self.previous.clone(),
            version: self.version.clone(),
        });
        staged.discard();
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
        checksum: sha256_hex(&fs::read(&downloaded.staged.program).map_err(failed)?),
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
        if trial.version == AGENT_VERSION && executable == trial.staged()?.program && trial.started
        {
            return Ok(Self {
                installed: Some(trial.executable.clone()),
                testing: Mutex::new(Some((trial, directory))),
                ..Self::default()
            });
        }
        if executable != trial.executable {
            return Ok(Self::default());
        }
        if trial.previous != AGENT_VERSION {
            trial.staged()?.discard();
            fs::remove_file(record())?;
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
                Ok(staged) => {
                    let error = Command::new(staged.program).args(["agent", "run"]).exec();
                    log::error("Could not start the new agent", error);
                }
                Err(error) => log::warning("Could not verify the new agent", error),
            }
        }
        trial.staged()?.discard();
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
        let Ok(answer) = client.call(AgentRequest::TargetVersion(())).await else {
            return;
        };
        if super::release_version(&answer) == Some(version.as_str()) {
            let failure = AgentRequest::ReportUpdateFailure {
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
            return Ok(trial.staged()?.program);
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
                Ok(()) => {
                    log::info("Installed the updated agent");
                    if installed_app::around(&trial.executable).is_some() {
                        return self.installed.clone();
                    }
                }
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

    async fn trial(home: &Sandbox) -> Trial {
        let executable = PathBuf::from(home.path("fleetfrog"));
        fs::write(&executable, "working").unwrap();
        let mut download = Download::save(&executable, b"replacement").await.unwrap();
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

    #[tokio::test]
    async fn a_trial_needs_two_minutes_on_a_configured_connection() {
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
        let download = Download::save(&executable, b"new").await.unwrap();
        stage(download, &executable, "99.0.0").unwrap();
        assert!(pending(&executable, "99.0.0").unwrap());
        let trial = Trial::load().unwrap().unwrap();
        let staged = trial.staged().unwrap().program;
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
        let trial = trial(&home).await;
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

    #[tokio::test]
    async fn only_a_verified_replacement_can_take_the_service_path() {
        let home = Sandbox::new();
        let trial = trial(&home).await;
        let path = trial.staged().unwrap().program;
        fs::write(&path, "partial").unwrap();
        assert!(trial.verify().is_err());
        assert_eq!(fs::read(&trial.executable).unwrap(), b"working");
        fs::write(&path, "replacement").unwrap();
        trial.verify().unwrap().promote().unwrap();
        assert_eq!(fs::read(&trial.executable).unwrap(), b"replacement");
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn finishing_an_update_leaves_a_later_installation_alone() {
        let home = Sandbox::new();
        let trial = trial(&home).await;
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

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn an_app_changes_places_whole_and_leaves_nothing_behind() {
        let home = Sandbox::new();
        let place = |name: &str| PathBuf::from(home.path(name));
        let write_app = |app: &Path, contents: &str| {
            let program = installed_app::program_in(app);
            fs::create_dir_all(program.parent().unwrap()).unwrap();
            fs::write(app.join("Contents/Info.plist"), contents).unwrap();
            fs::write(&program, contents).unwrap();
            program
        };
        let executable = write_app(&place("FleetFrog.app"), "working");
        write_app(&place("new/FleetFrog.app"), "replacement");
        let packed = Command::new("/usr/bin/ditto")
            .args(["-c", "-k", "--keepParent"])
            .args([place("new/FleetFrog.app"), place("new/archive.zip")])
            .status()
            .unwrap();
        assert!(packed.success());

        let archive = fs::read(place("new/archive.zip")).unwrap();
        let mut download = Download::save(&executable, &archive).await.unwrap();
        download.retained = true;
        let trial = Trial {
            inode: executable.metadata().unwrap().ino(),
            executable: executable.clone(),
            previous: "1.0.0".into(),
            version: "2.0.0".into(),
            suffix: download.suffix.clone(),
            checksum: sha256_hex(b"replacement"),
            started: true,
        };
        let staged = trial.staged().unwrap();
        assert_eq!(fs::read(&executable).unwrap(), b"working");

        let recovery = Recovery {
            installed: Some(executable.clone()),
            testing: Mutex::new(Some((trial, File::open(home.path("")).unwrap()))),
            ..Recovery::default()
        };
        assert_eq!(recovery.running_executable().unwrap(), staged.program);
        assert_eq!(recovery.heartbeat(Some(STEADY)), Some(executable.clone()));
        assert_eq!(fs::read(&executable).unwrap(), b"replacement");
        assert_eq!(
            fs::read(place("FleetFrog.app/Contents/Info.plist")).unwrap(),
            b"replacement"
        );
        assert!(!staged.place.exists());
    }
}
