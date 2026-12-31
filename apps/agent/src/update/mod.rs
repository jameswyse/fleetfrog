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
mod signature;

pub use recovery::{Recovery, discard_removed_app};

use std::cmp::Ordering;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use serde_json::Value;
use url::Url;

use crate::audit::{self, AuditEntry};
use crate::config::{self, AgentConfig};
use crate::http::{self, GetError};
use crate::hub::rpc::HubClient;
use crate::installed_app;
use crate::policy;
use crate::process::run_tool;
use crate::protocol::AgentRequest;
use crate::service;
use crate::version::AGENT_VERSION;
use signature::RELEASE_KEYS;

/// Whether this binary came from a GitHub release, whose later releases can replace it. The
/// release workflow builds with `FLEETFROG_RELEASE=1`, and `build.rs` turns that into this cfg.
pub const UPDATES_ITSELF: bool = cfg!(fleetfrog_release);

pub const BUILT_FROM_SOURCE: &str = "This agent was built from source, so it can't update itself. Update it with Git and build it again.";

const RELEASES: &str = "https://github.com/jameswyse/fleetfrog/releases/download";

const ED25519_SIGNATURE: &str = "SHA256SUMS.sig";
const ML_DSA_SIGNATURE: &str = "SHA256SUMS.ml-dsa-87.sig";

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

/// A version's first three numbers, or zeros when it doesn't start with them.
fn version_numbers(version: &str) -> [u64; 3] {
    let digits = |part: &str| -> Option<u64> {
        part.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then(|| part.parse().ok())?
    };
    let mut parts = version.splitn(3, '.');
    let major = parts.next().and_then(digits);
    let minor = parts.next().and_then(digits);
    // The last number may be followed by a pre-release or build suffix.
    let patch = parts.next().and_then(|part| {
        digits(
            &part[..part
                .find(|c: char| !c.is_ascii_digit())
                .unwrap_or(part.len())],
        )
    });

    match (major, minor, patch) {
        (Some(major), Some(minor), Some(patch)) => [major, minor, patch],
        _ => [0; 3],
    }
}

/// Whether `version` is a plain release number such as `0.2.0`, as every FleetFrog release is.
fn is_release_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();

    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
}

/// Orders versions such as `0.1.10` and `0.2.0` by their numbers, as the protocol package's
/// `compareVersions` does, ignoring any pre-release suffix.
pub fn compare_versions(left: &str, right: &str) -> Ordering {
    version_numbers(left).cmp(&version_numbers(right))
}

/// The release asset built for this machine, as the release workflow names it.
fn asset_name(executable: &Path) -> Option<&'static str> {
    if installed_app::around(executable).is_some() {
        return Some(APP_ARCHIVE);
    }

    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Some("fleetfrog-linux-x86_64"),
        ("linux", "aarch64") => Some("fleetfrog-linux-aarch64"),
        ("macos", "aarch64") => Some("fleetfrog-macos-aarch64"),
        _ => None,
    }
}

/// The checksum `SHA256SUMS` lists for `asset`, in `sha256sum`'s format.
fn listed_checksum<'a>(sums: &'a str, asset: &str) -> Option<&'a str> {
    sums.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        let checksum = fields.next()?;
        // `sha256sum --binary` marks each name with an asterisk.
        let name = fields.next()?.trim_start_matches('*');

        (name == asset).then_some(checksum)
    })
}

async fn download(version: &str, name: &str) -> Result<Vec<u8>, String> {
    let url = Url::parse(&format!("{RELEASES}/v{version}/{name}"))
        .map_err(|error| format!("Could not form the address of {name}: {error}"))?;

    http::get(&url).await.map_err(|error| match error {
        GetError::Status(404) if name == "SHA256SUMS" => {
            format!("There is no FleetFrog {version} release on GitHub.")
        }
        GetError::Status(404) if [ED25519_SIGNATURE, ML_DSA_SIGNATURE].contains(&name) => format!(
            "FleetFrog {version} has no {name}, so the release's signature didn't check out and it wasn't installed."
        ),
        GetError::Status(404) => format!("FleetFrog {version} has no {name} to download."),
        error => format!("Could not download {name} for FleetFrog {version}: {error}."),
    })
}

pub async fn released_file(version: &str, name: &str) -> Result<Vec<u8>, String> {
    let sums = download(version, "SHA256SUMS").await?;
    let ed25519 = download(version, ED25519_SIGNATURE).await?;
    let ml_dsa = match RELEASE_KEYS.ml_dsa_87 {
        Some(_) => Some(download(version, ML_DSA_SIGNATURE).await?),
        None => None,
    };

    RELEASE_KEYS
        .verify(&sums, &ed25519, ml_dsa.as_deref())
        .map_err(|reason| {
            format!(
                "The release's signature didn't check out ({reason}), so FleetFrog {version} wasn't installed."
            )
        })?;

    let checksum = listed_checksum(&String::from_utf8_lossy(&sums), name)
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| format!("FleetFrog {version} lists no checksum for {name}."))?;
    let file = download(version, name).await?;

    if crate::sha256_hex(&file) != checksum {
        return Err(format!(
            "The download of {name} doesn't match the checksum FleetFrog {version} lists, so it wasn't installed."
        ));
    }

    Ok(file)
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

    fn install(self) -> Result<(), String> {
        self.staged.promote().map_err(|error| {
            format!(
                "Could not replace the agent at {}: {error}.",
                self.staged.installed.display()
            )
        })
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
    if !UPDATES_ITSELF {
        return Err(BUILT_FROM_SOURCE.into());
    }

    // The version becomes part of the download's address, so anything but a release number could
    // point it at another repository's files.
    if !is_release_version(version) {
        return Err(format!("\"{version}\" isn't a FleetFrog release version."));
    }

    if compare_versions(version, AGENT_VERSION) != Ordering::Greater {
        return Err(format!(
            "The agent runs {AGENT_VERSION}, so it won't install {version}, which isn't newer."
        ));
    }

    let executable = match &source {
        Source::Agent(Some(path)) => path.clone(),
        _ => service::agent_executable()?,
    };
    let asset = asset_name(&executable).ok_or_else(|| {
        format!(
            "There is no FleetFrog agent build for {} on {}.",
            std::env::consts::OS,
            std::env::consts::ARCH
        )
    })?;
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

    if let (Source::Agent(_), Some(updating)) = (source, updating) {
        recovery::stage(downloaded, &executable, version, &updating)?;
        return Ok(executable);
    }

    downloaded.install()?;
    audit::write(AuditEntry::AgentUpdated {
        previous_version: AGENT_VERSION.into(),
        version: version.into(),
    });

    Ok(executable)
}

pub enum TargetError {
    Unreachable(String),
    MachineRemoved,
    Failed(String),
}

pub(crate) fn release_version(value: &Value) -> Option<&str> {
    value
        .get("version")
        .and_then(Value::as_str)
        .filter(|version| is_release_version(version))
}

/// The version the hub wants its agents to run: its own. Asked on a connection of its own, which
/// never sends `Connect`, so it works beside a running agent.
pub async fn target_version(config: &AgentConfig) -> Result<String, TargetError> {
    let client = HubClient::connect(config)
        .await
        .map_err(TargetError::Unreachable)?;
    let answer = client.call(AgentRequest::TargetVersion(())).await;

    client.close().await;

    match answer {
        Ok(value) => release_version(&value).map(String::from).ok_or_else(|| {
            TargetError::Failed(format!(
                "The hub answered without a release version: {value}"
            ))
        }),
        Err(error) if error.is_tagged("Unauthorised") => Err(TargetError::MachineRemoved),
        Err(error) => Err(TargetError::Failed(error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_versions_by_their_numbers() {
        assert_eq!(compare_versions("0.1.10", "0.2.0"), Ordering::Less);
        assert_eq!(compare_versions("0.10.0", "0.9.9"), Ordering::Greater);
        assert_eq!(compare_versions("1.2.3", "1.2.3"), Ordering::Equal);
        assert_eq!(compare_versions("1.2.3-beta.1", "1.2.3"), Ordering::Equal);
        assert_eq!(compare_versions("unknown", "0.0.1"), Ordering::Less);
    }

    #[test]
    fn accepts_only_release_numbers_as_versions_to_download() {
        assert!(is_release_version("0.2.0"));
        assert!(is_release_version("10.0.12"));
        assert!(!is_release_version(
            "9.9.9/../../../other/repo/releases/download/v1"
        ));
        assert!(!is_release_version("0.2.0-beta.1"));
        assert!(!is_release_version("0.2"));
        assert!(!is_release_version("0..2"));
    }

    #[test]
    fn finds_an_assets_checksum() {
        let sums = "e0fb  fleetfrog-linux-aarch64\nbe1a  fleetfrog-linux-x86_64\n28a3 *fleetfrog-macos-aarch64\n";

        assert_eq!(
            listed_checksum(sums, "fleetfrog-linux-x86_64"),
            Some("be1a")
        );
        assert_eq!(
            listed_checksum(sums, "fleetfrog-macos-aarch64"),
            Some("28a3")
        );
        assert_eq!(listed_checksum(sums, "fleetfrog-linux"), None);
    }
}
