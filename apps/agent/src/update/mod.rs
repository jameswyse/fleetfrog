//! Updating the agent to its hub's version. Every FleetFrog package shares one version, and each
//! release publishes the agent's binaries with the hub image, so the hub's version names the
//! release to install. An agent never installs a version older than or the same as its own.
//!
//! Installing follows `scripts/release/install.sh`: the new binary is downloaded beside the
//! installed one and checked against the release's `SHA256SUMS`, whose signatures are checked
//! first, then renamed into place. A running agent keeps its old copy, and macOS runs the new one
//! instead of refusing a binary changed in place.

pub mod changelog;
mod recovery;
#[cfg(target_os = "macos")]
pub(crate) use recovery::settings_lock;
mod release;
mod signature;

pub use recovery::{Recovery, discard_removed_app};
pub(crate) use release::release_version;
pub use release::{
    BUILT_FROM_SOURCE, TargetError, UPDATES_ITSELF, compare_versions, newer_release_asset,
    released_file, target_version,
};

use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::config;
use crate::installed_app;
use crate::policy;
use crate::process::run_tool;
use crate::service;
use crate::version::AGENT_VERSION;

/// The start of the download's name, as `install.sh` names it. The rest is random, and the file is
/// created new, so nothing can plant a file or link there first.
const DOWNLOAD_PREFIX: &str = ".fleetfrog.download.";

const APP_ARCHIVE: &str = "FleetFrog.zip";
const APP: &str = "FleetFrog.app";

pub fn staged_check() -> Option<Check> {
    let program = std::env::args_os().next()?;
    let suffix = Path::new(&program)
        .file_name()?
        .to_str()?
        .strip_prefix(DOWNLOAD_PREFIX)?;

    let from_released_agent =
        suffix.len() == 16 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit());
    Some(if from_released_agent {
        Check::Update
    } else {
        Check::Install
    })
}

pub enum Check {
    Update,
    Install,
    Pair,
}

pub async fn check(mode: Check) -> Result<(), &'static str> {
    if matches!(mode, Check::Install | Check::Pair) {
        std::env::current_exe()
            .and_then(std::fs::File::open)
            .and_then(|file| file.sync_all())
            .map_err(|_| "Couldn't save the new agent to disk. Check the drive and try again.")?;
    }
    policy::load_policy().map_err(|_| "The new agent couldn't read the saved policy.")?;
    if matches!(mode, Check::Pair) {
        return Ok(());
    }

    let unreadable = "The new agent couldn't read the saved pairing.";
    let Some(config) = config::load_agent_config().map_err(|_| unreadable)? else {
        return match mode {
            Check::Update => {
                let account = crate::client::connection::account().map_err(|_| unreadable)?;
                match account.version().await {
                    Ok(version) if version == AGENT_VERSION => Ok(()),
                    _ => Err("The new client could not confirm the hub version."),
                }
            }
            _ => Ok(()),
        };
    };

    let timeout = std::time::Duration::from_secs(45);
    match tokio::time::timeout(timeout, target_version(&config)).await {
        Ok(Ok(version)) if version == AGENT_VERSION => Ok(()),
        Ok(Ok(_)) => Err("The hub runs a different version. Check its version and try again."),
        Ok(Err(TargetError::MachineRemoved)) => {
            Err("The hub no longer recognises this machine. Pair it again.")
        }
        _ => Err("The new agent couldn't confirm the hub's version. Check the hub and try again."),
    }
}

/// Where a download waits beside what it replaces: the program, or the whole app around it.
struct Staged {
    installed: PathBuf,
    place: PathBuf,
    program: PathBuf,
    app: Option<PathBuf>,
}

impl Staged {
    fn new(executable: &Path, suffix: &str) -> Staged {
        let app = installed_app::around(executable);
        let installed = app.unwrap_or(executable);
        let name = app.map_or_else(|| suffix.into(), name_for_app);
        let place = installed.with_file_name(format!("{DOWNLOAD_PREFIX}{name}"));
        let app = app.map(|_| place.join(APP));

        Staged {
            installed: installed.into(),
            program: app
                .as_deref()
                .map_or_else(|| place.clone(), installed_app::program_in),
            place,
            app,
        }
    }

    fn create(&self, contents: &[u8]) -> std::io::Result<()> {
        if self.app.is_some() {
            return std::fs::DirBuilder::new().mode(0o700).create(&self.place);
        }

        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o755)
            .open(&self.place)?;

        file.write_all(contents)
            // The mode above passes through the umask, and the binary must be executable.
            .and_then(|()| file.set_permissions(std::fs::Permissions::from_mode(0o755)))
            .and_then(|()| file.sync_all())
            .inspect_err(|_| self.discard())
    }

    fn promote(&self) -> std::io::Result<()> {
        match &self.app {
            Some(app) => installed_app::swap(app, &self.installed)?,
            None => std::fs::rename(&self.place, &self.installed)?,
        }

        std::fs::File::open(self.installed.parent().unwrap())?.sync_all()
    }

    fn discard(&self) {
        let _ = match &self.app {
            Some(_) => std::fs::remove_dir_all(&self.place),
            None => std::fs::remove_file(&self.place),
        };
    }
}

fn name_for_app(app: &Path) -> String {
    let owner = format!("{}\n{}", config::config_directory(), app.display());

    crate::sha256_hex(owner.as_bytes())[..16].into()
}

struct Download {
    staged: Staged,
    suffix: String,
    checksum: String,
    retained: bool,
}

impl Download {
    async fn save(executable: &Path, contents: &[u8]) -> Result<Download, String> {
        let suffix = crate::random_suffix();
        let staged = Staged::new(executable, &suffix);

        if staged.app.is_some() {
            staged.discard();
        }

        staged.create(contents).map_err(|error| {
            let place = staged.place.display();

            match (error.kind(), staged.place.parent()) {
                (std::io::ErrorKind::PermissionDenied, Some(folder)) => format!(
                    "The agent can't write to {}, where it's installed. Update it as the user who installed it.",
                    folder.display()
                ),
                _ => format!("Could not save the new agent to {place}: {error}."),
            }
        })?;

        let mut download = Download {
            staged,
            suffix,
            checksum: crate::sha256_hex(contents),
            retained: false,
        };

        if download.staged.app.is_some() {
            unpack(contents, &download.staged.place).await?;
            download.checksum = std::fs::read(&download.staged.program)
                .map(|program| crate::sha256_hex(&program))
                .map_err(|error| format!("The downloaded app has no program: {error}."))?;
        }

        Ok(download)
    }
}

impl Drop for Download {
    fn drop(&mut self) {
        if !self.retained {
            self.staged.discard();
        }
    }
}

/// Unpacks an app's zip with macOS's own tool, which keeps its signature.
pub async fn unpack(archive: &[u8], folder: &Path) -> Result<(), String> {
    let file = folder.join("archive.zip");

    std::fs::write(&file, archive).map_err(|error| error.to_string())?;
    run_tool(
        "/usr/bin/ditto",
        "/",
        &[
            "-x",
            "-k",
            &file.to_string_lossy(),
            &folder.to_string_lossy(),
        ],
    )
    .await
    .map_err(|error| error.message)?;
    std::fs::remove_file(file).map_err(|error| error.to_string())
}

pub enum Source {
    Client,
    Agent(Option<PathBuf>),
}

pub async fn install(version: &str, source: Source) -> Result<PathBuf, String> {
    let program = newer_release_asset(version)?;
    let executable = match &source {
        Source::Agent(Some(path)) => path.clone(),
        _ => service::agent_executable()?,
    };
    let asset = installed_app::around(&executable).map_or(program, |_| APP_ARCHIVE);
    if matches!(source, Source::Agent(_)) && recovery::pending(&executable, version)? {
        return Ok(executable);
    }
    let updating = match source {
        Source::Client if asset != APP_ARCHIVE => None,
        _ => Some(recovery::begin(&executable)?),
    };
    let contents = released_file(version, asset).await?;
    let downloaded = Download::save(&executable, &contents).await?;
    let reported = run_tool(
        &downloaded.staged.program.to_string_lossy(),
        ".",
        &["check-update"],
    )
    .await
    .map_err(|error| format!("Kept version {AGENT_VERSION}. {error}"))?;

    if reported.trim() != version {
        return Err(format!(
            "The downloaded agent reports version {}, not {version}, so it wasn't installed.",
            reported.trim()
        ));
    }

    match (source, &updating) {
        (Source::Agent(_), Some(updating)) => {
            recovery::stage(downloaded, &executable, version, updating)?;
        }
        _ => recovery::install(&downloaded, &executable, version)?,
    }

    Ok(executable)
}
