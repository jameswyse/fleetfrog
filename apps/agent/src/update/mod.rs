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
mod release;
mod signature;

pub use recovery::Recovery;
pub(crate) use release::release_version;
pub use release::{
    BUILT_FROM_SOURCE, TargetError, UPDATES_ITSELF, compare_versions, newer_release_asset,
    released_file, target_version,
};

use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::audit::{self, AuditEntry};
use crate::config;
use crate::policy;
use crate::process::run_tool;
use crate::service;
use crate::version::AGENT_VERSION;

/// The start of the download's name, as `install.sh` names it. The rest is random, and the file is
/// created new, so nothing can plant a file or link there first.
const DOWNLOAD_PREFIX: &str = ".fleetfrog.download.";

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

struct Download {
    path: PathBuf,
    suffix: String,
    retained: bool,
}

impl Download {
    fn write(directory: &Path, contents: &[u8]) -> Result<Download, String> {
        let suffix = crate::random_suffix();
        let path = directory.join(format!("{DOWNLOAD_PREFIX}{suffix}"));
        let failed = |error: std::io::Error| {
            if error.kind() == std::io::ErrorKind::PermissionDenied {
                format!(
                    "The agent can't write to {}, where it's installed. Update it as the user who installed it.",
                    directory.display()
                )
            } else {
                format!(
                    "Could not save the new agent to {}: {error}.",
                    path.display()
                )
            }
        };
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o755)
            .open(&path)
            .map_err(failed)?;
        // From here the file is the download's, so a failed write still removes it.
        let download = Download {
            path: path.clone(),
            suffix,
            retained: false,
        };

        file.write_all(contents)
            // The mode above passes through the umask, and the binary must be executable.
            .and_then(|()| file.set_permissions(std::fs::Permissions::from_mode(0o755)))
            .and_then(|()| file.sync_all())
            .map_err(failed)?;

        Ok(download)
    }

    fn install(mut self, executable: &Path) -> Result<(), String> {
        std::fs::rename(&self.path, executable).map_err(|error| {
            format!(
                "Could not replace the agent at {}: {error}.",
                executable.display()
            )
        })?;
        self.retained = true;

        Ok(())
    }
}

impl Drop for Download {
    fn drop(&mut self) {
        if !self.retained {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub enum Source {
    Client,
    Agent(Option<PathBuf>),
}

pub async fn install(version: &str, source: Source) -> Result<PathBuf, String> {
    let asset = newer_release_asset(version)?;
    let executable = match &source {
        Source::Agent(Some(path)) => path.clone(),
        _ => service::agent_executable()?,
    };
    if matches!(source, Source::Agent(_)) && recovery::pending(&executable, version)? {
        return Ok(executable);
    }
    let directory = executable
        .parent()
        .ok_or_else(|| format!("{} has no folder.", executable.display()))?;
    let binary = released_file(version, asset).await?;
    let downloaded = Download::write(directory, &binary)?;
    let reported = run_tool(&downloaded.path.to_string_lossy(), ".", &["check-update"])
        .await
        .map_err(|error| format!("Kept version {AGENT_VERSION}. {error}"))?;

    if reported.trim() != version {
        return Err(format!(
            "The downloaded agent reports version {}, not {version}, so it wasn't installed.",
            reported.trim()
        ));
    }

    if !matches!(source, Source::Client) {
        recovery::stage(downloaded, &executable, version, crate::sha256_hex(&binary))?;
        return Ok(executable);
    }

    downloaded.install(&executable)?;
    audit::write(AuditEntry::AgentUpdated {
        previous_version: AGENT_VERSION.into(),
        version: version.into(),
    });

    Ok(executable)
}
