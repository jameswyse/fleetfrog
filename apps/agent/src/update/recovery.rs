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
use crate::core_protocol::CoreRequest;
use crate::files::{create_private_folder, replace_private};
use crate::hub::rpc::HubClient;
use crate::installed_app;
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

#[cfg(target_os = "macos")]
pub(crate) fn settings_lock(exclusive: bool) -> io::Result<File> {
    create_private_folder(&config::config_directory())?;
    let directory = File::open(config::config_directory())?;
    if exclusive {
        directory.try_lock()?;
    } else {
        directory.try_lock_shared()?;
    }
    if let Some(trial) = Trial::load()?
        && (!trial.started || trial.staged()?.program.exists())
    {
        return Err(io::ErrorKind::WouldBlock.into());
    }
    Ok(directory)
}

fn rollback_message() -> String {
    format!(
        "The update ended before the new agent stayed connected for two minutes. Kept {AGENT_VERSION}."
    )
}

impl Trial {
    fn new(downloaded: &Download, executable: &Path, version: &str) -> io::Result<Self> {
        Ok(Trial {
            executable: executable.into(),
            inode: executable.metadata()?.ino(),
            previous: AGENT_VERSION.into(),
            version: version.into(),
            suffix: downloaded.suffix.clone(),
            checksum: downloaded.checksum.clone(),
            started: false,
        })
    }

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
            || staged
                .app
                .as_deref()
                .is_some_and(|app| !installed_app::is_sealed(app))
        {
            return Err(io::Error::other("The agent changed during the update."));
        }
        Ok(staged)
    }

    fn replace(&self) -> io::Result<()> {
        let staged = self.verify()?;
        staged.promote()?;
        audit::write(AuditEntry::AgentUpdated {
            previous_version: self.previous.clone(),
            version: self.version.clone(),
        });
        staged.discard();
        Ok(())
    }

    fn commit(&self) -> io::Result<()> {
        self.replace()?;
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

fn not_prepared(error: io::Error) -> String {
    format!("Could not prepare the agent update: {error}.")
}

pub(super) fn begin(executable: &Path) -> Result<File, String> {
    create_private_folder(&config::config_directory()).map_err(not_prepared)?;
    let directory = lock().map_err(|error| match error.kind() {
        io::ErrorKind::WouldBlock => "An agent update is already in progress.".into(),
        _ => not_prepared(error),
    })?;
    if let Some(previous) = Trial::load().map_err(not_prepared)?
        && previous.previous == AGENT_VERSION
        && previous.executable == executable
        && !previous.started
        && previous.verify().is_ok()
    {
        return Err("Restart the agent to finish its pending update.".into());
    }
    Ok(directory)
}

pub(super) fn stage(
    mut downloaded: Download,
    executable: &Path,
    version: &str,
    directory: &File,
) -> Result<(), String> {
    Trial::new(&downloaded, executable, version)
        .and_then(|trial| trial.save(directory))
        .map_err(not_prepared)?;
    downloaded.retained = true;
    Ok(())
}

pub(super) fn install(
    downloaded: &Download,
    executable: &Path,
    version: &str,
) -> Result<(), String> {
    Trial::new(downloaded, executable, version)
        .and_then(|trial| trial.replace())
        .map_err(|error| {
            format!(
                "Could not replace the agent at {}: {error}.",
                downloaded.staged.installed.display()
            )
        })
}

fn discard_unfinished_app(executable: &Path) {
    if installed_app::around(executable).is_some()
        && let Ok(_directory) = lock()
        && matches!(Trial::load(), Ok(None))
    {
        Staged::new(executable, "").discard();
    }
}

pub fn discard_removed_app(executable: &Path) {
    Staged::new(executable, "").discard();

    if let Ok(Some(trial)) = Trial::load()
        && trial.executable == executable
    {
        let _ = fs::remove_file(record());
    }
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
            if let Ok(executable) = service::agent_executable() {
                discard_unfinished_app(&executable);
            }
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
            checksum: download.checksum.clone(),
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
                .env("FLEETFROG_CONFIG_DIR", home.path("new/config"))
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
        let updating = begin(&executable).unwrap();
        assert_eq!(
            begin(&executable).unwrap_err(),
            "An agent update is already in progress."
        );
        let download = Download::save(&executable, b"new").await.unwrap();
        stage(download, &executable, "99.0.0", &updating).unwrap();
        drop(updating);
        assert!(begin(&executable).is_err());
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
    async fn installing_without_a_trial_refuses_a_changed_download() {
        let home = Sandbox::new();
        let executable = PathBuf::from(home.path("fleetfrog"));
        fs::write(&executable, "working").unwrap();
        let download = Download::save(&executable, b"replacement").await.unwrap();
        fs::write(&download.staged.program, "changed").unwrap();
        assert!(install(&download, &executable, "2.0.0").is_err());
        assert_eq!(fs::read(&executable).unwrap(), b"working");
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
    fn signed_app(app: &Path, version: &str) -> PathBuf {
        let program = installed_app::program_in(app);
        let properties = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>net.fleetfrog.test</string><key>CFBundleExecutable</key><string>FleetFrog</string><key>CFBundleVersion</key><string>{version}</string></dict></plist>"#
        );

        fs::create_dir_all(program.parent().unwrap()).unwrap();
        fs::write(app.join("Contents/Info.plist"), properties).unwrap();
        fs::copy("/usr/bin/true", &program).unwrap();

        let signed = Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-"])
            .arg(app)
            .output()
            .unwrap();

        assert!(signed.status.success(), "{signed:?}");
        program
    }

    #[cfg(target_os = "macos")]
    fn packed_app(home: &Sandbox, version: &str) -> Vec<u8> {
        let (app, archive) = (home.path("new/FleetFrog.app"), home.path("new/archive.zip"));

        signed_app(Path::new(&app), version);

        let packed = Command::new("/usr/bin/ditto")
            .args(["-c", "-k", "--keepParent", &app, &archive])
            .status()
            .unwrap();

        assert!(packed.success());
        fs::read(archive).unwrap()
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn an_app_changes_places_whole_and_leaves_nothing_behind() {
        let home = Sandbox::new();
        let executable = signed_app(Path::new(&home.path("FleetFrog.app")), "1");
        let version =
            || fs::read_to_string(home.path("FleetFrog.app/Contents/Info.plist")).unwrap();
        let mut download = Download::save(&executable, &packed_app(&home, "2"))
            .await
            .unwrap();
        download.retained = true;
        let trial = Trial {
            inode: executable.metadata().unwrap().ino(),
            executable: executable.clone(),
            previous: "1.0.0".into(),
            version: "2.0.0".into(),
            suffix: download.suffix.clone(),
            checksum: download.checksum.clone(),
            started: true,
        };
        let staged = trial.verify().unwrap();
        let properties = staged.app.as_ref().unwrap().join("Contents/Info.plist");
        let released = fs::read_to_string(&properties).unwrap();

        fs::write(&properties, released.replace("net.fleetfrog.test", "other")).unwrap();
        assert!(trial.verify().is_err());
        assert!(install(&download, &executable, "2.0.0").is_err());
        fs::write(&properties, &released).unwrap();
        assert!(version().contains("<string>1</string>"));

        let recovery = Recovery {
            installed: Some(executable.clone()),
            testing: Mutex::new(Some((trial, File::open(home.path("")).unwrap()))),
            ..Recovery::default()
        };
        assert_eq!(recovery.running_executable().unwrap(), staged.program);
        assert_eq!(recovery.heartbeat(Some(STEADY)), Some(executable.clone()));
        assert_eq!(version(), released);
        assert!(!staged.place.exists());
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn an_interrupted_app_download_is_cleared_without_touching_a_pending_update() {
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
        let executable = signed_app(Path::new(&home.path("FleetFrog.app")), "1");
        let archive = packed_app(&home, "2");
        let interrupted = || async {
            let mut download = Download::save(&executable, &archive).await.unwrap();
            download.retained = true;
            download.staged.place.clone()
        };

        let place = interrupted().await;
        assert!(place.exists());
        discard_unfinished_app(&executable);
        assert!(!place.exists());

        interrupted().await;
        let updating = begin(&executable).unwrap();
        discard_unfinished_app(&executable);
        assert!(place.exists());

        let download = Download::save(&executable, &archive).await.unwrap();
        stage(download, &executable, "99.0.0", &updating).unwrap();
        drop(updating);
        discard_unfinished_app(&executable);
        assert!(pending(&executable, "99.0.0").unwrap());

        discard_removed_app(&executable);
        assert!(!place.exists());
        assert!(Trial::load().unwrap().is_none());
        assert!(executable.exists());
    }
}
