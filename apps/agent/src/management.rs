use std::os::unix::fs::MetadataExt;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::audit::{self, AuditEntry};
use crate::config::{self, AgentPolicy};
use crate::protocol::Tier;
use crate::{private_folders, transfer::access};

pub const WARNING: &str = "This lets the hub see excluded and shared folders, collect sessions, read logs, stop services and delete work or Docker volumes.";
const LOCAL: &str = "This machine doesn't allow dashboard management.";
const STALE: &str = "The settings changed. Check them and try again.";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    revision: String,
    has_send: bool,
    has_receive: bool,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Folders {
    excluded: Vec<String>,
    send: Vec<String>,
    receive: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "_tag", deny_unknown_fields)]
pub enum Operation {
    Folders,
    Permission { tier: Tier, allow: bool },
    Exclude { path: String },
    Include { path: String },
    RemoveTransferFolder { path: String, receive: bool },
}

pub fn enabled() -> bool {
    config::load_policy().is_ok_and(|p| p.allows(Tier::Management))
}

#[derive(PartialEq, Eq)]
struct Version {
    files: [Option<(u64, i64, i64)>; 3],
    revision: String,
}

static CURRENT: Mutex<Option<Version>> = Mutex::new(None);

fn revision() -> String {
    let files = [
        config::policy_path(),
        private_folders::list_path(),
        access::file(),
    ]
    .map(|path| {
        std::fs::metadata(path)
            .ok()
            .map(|m| (m.ino(), m.ctime(), m.ctime_nsec()))
    });
    let mut current = CURRENT.lock().unwrap();
    if let Some(version) = current.as_ref()
        && version.files == files
    {
        return version.revision.clone();
    }
    let revision = crate::random_suffix();
    *current = Some(Version {
        files,
        revision: revision.clone(),
    });
    revision
}

pub fn snapshot() -> Result<(AgentPolicy, Status), config::ConfigUnavailable> {
    let _lock = config::lock_policy()?;
    let policy = config::load_policy()?;
    let transfers = policy
        .allows(Tier::Management)
        .then(access::read)
        .and_then(Result::ok);
    let has = |tier| {
        transfers
            .as_ref()
            .is_some_and(|s| !s.roots(tier).is_empty())
    };
    Ok((
        policy,
        Status {
            revision: revision(),
            has_send: has(Tier::Send),
            has_receive: has(Tier::Receive),
        },
    ))
}

fn authorised(policy: &AgentPolicy, operation: &Operation) -> Result<(), String> {
    match operation {
        Operation::Permission {
            tier: Tier::Management,
            ..
        } => Err("Only the machine can change dashboard management.".into()),
        Operation::Permission {
            tier:
                Tier::Git
                | Tier::Cleanup
                | Tier::Update
                | Tier::Sessions
                | Tier::Containers
                | Tier::ContainerControl
                | Tier::ContainerCleanup,
            allow: false,
        } => Ok(()),
        _ if !policy.allows(Tier::Management) => Err(LOCAL.into()),
        Operation::Permission {
            tier: Tier::ContainerControl | Tier::ContainerCleanup,
            allow: true,
        } if !policy.allows(Tier::Containers) => Err("Turn on container inventory first.".into()),
        _ => Ok(()),
    }
}

fn set(tier: Tier, allow: bool) -> Result<(), String> {
    if allow && matches!(tier, Tier::Send | Tier::Receive) {
        let settings = access::read()?;
        if settings.roots(tier).is_empty() {
            return Err("Add a transfer folder on the machine first.".into());
        }
        for root in settings.roots(tier) {
            root.open()?;
        }
    }
    let tiers = [tier];
    let (on, off): (&[Tier], &[Tier]) = if allow { (&tiers, &[]) } else { (&[], &tiers) };
    config::change_locked(on, off).map_err(|e| e.message)?;
    Ok(())
}

pub fn apply(
    expected: &str,
    actor: String,
    operation: Operation,
) -> Result<Option<Folders>, String> {
    let _lock = config::lock_policy().map_err(|e| e.message)?;
    let policy = config::load_policy().map_err(|e| e.message)?;
    authorised(&policy, &operation)?;
    if expected != revision() {
        return Err(STALE.into());
    }
    match &operation {
        Operation::Folders => {
            let settings = if std::path::Path::new(&access::file())
                .try_exists()
                .map_err(|e| e.to_string())?
            {
                Some(access::read()?)
            } else {
                None
            };
            let paths = |tier| {
                settings
                    .iter()
                    .flat_map(|s| s.roots(tier))
                    .map(|r| r.path.clone())
                    .collect()
            };
            return Ok(Some(Folders {
                excluded: private_folders::load().map_err(|e| e.message)?.paths(),
                send: paths(Tier::Send),
                receive: paths(Tier::Receive),
            }));
        }
        Operation::Permission { tier, allow } => set(*tier, *allow)?,
        Operation::Exclude { path } => {
            if !path.starts_with('/')
                || path.contains('\0')
                || crate::paths::resolve("/", path) != *path
                || !private_folders::is_folder_or_missing(path)
            {
                return Err("Enter a full folder path on this machine.".into());
            }
            private_folders::keep_locked(path).map_err(|e| e.message)?;
        }
        Operation::Include { path } => {
            if !private_folders::load()
                .map_err(|e| e.message)?
                .paths()
                .contains(path)
            {
                return Err(STALE.into());
            }
            private_folders::share_locked(path)
                .map_err(|e| e.message)?
                .map_err(|_| "A parent folder still excludes these sessions.")?;
        }
        Operation::RemoveTransferFolder { path, receive } => {
            let tier = if *receive { Tier::Receive } else { Tier::Send };
            let mut settings = access::read()?;
            if !settings.roots(tier).iter().any(|r| r.path == *path) {
                return Err(STALE.into());
            }
            if let Some(root) = settings
                .roots(tier)
                .iter()
                .find(|r| crate::paths::is_below(path, &r.path))
            {
                return Err(format!(
                    "This folder is also shared through {}. Remove that folder first.",
                    root.path
                ));
            }
            settings.remove(tier, path)?;
            if settings.roots(tier).is_empty() {
                set(tier, false)?;
            }
        }
    }
    *CURRENT.lock().unwrap() = None;
    audit::write(AuditEntry::DashboardChange { actor, operation });
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;
    use std::process::Command;

    #[test]
    fn local_management_and_revisions_bound_changes() {
        let name = "management::tests::local_management_and_revisions_bound_changes";
        if std::env::var("FLEETFROG_MANAGEMENT_TEST").as_deref() != Ok(name) {
            let sandbox = Sandbox::new();
            let output = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", name])
                .env("FLEETFROG_MANAGEMENT_TEST", name)
                .env("FLEETFROG_CONFIG_DIR", sandbox.path("config"))
                .env("HOME", sandbox.path(""))
                .env("XDG_STATE_HOME", sandbox.path("state"))
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stdout)
            );
            return;
        }
        let change = |op| apply(&snapshot().unwrap().1.revision, "admin".into(), op);
        let allow = |tier| Operation::Permission { tier, allow: true };
        assert!(!enabled());
        for op in [
            Operation::Folders,
            allow(Tier::Management),
            allow(Tier::Containers),
            Operation::Exclude {
                path: "/private".into(),
            },
            Operation::RemoveTransferFolder {
                receive: true,
                path: "/folder".into(),
            },
        ] {
            assert!(change(op).is_err());
        }
        change(Operation::Permission {
            tier: Tier::Git,
            allow: false,
        })
        .unwrap();
        assert!(!config::load_policy().unwrap().allows(Tier::Git));
        config::change_policy(&[Tier::Management], &[]).unwrap();
        assert!(change(allow(Tier::Management)).is_err());
        assert!(change(allow(Tier::Receive)).is_err());
        assert!(!std::path::Path::new(&access::file()).exists());
        assert!(
            serde_json::from_str::<Operation>(r#"{"_tag":"AddTransferFolder","path":"/folder"}"#)
                .is_err()
        );
        assert!(
            serde_json::from_str::<Operation>(
                r#"{"_tag":"Permission","tier":"receive","allow":true,"path":"/folder"}"#
            )
            .is_err()
        );
        let old = snapshot().unwrap().1.revision;
        apply(&old, "admin".into(), allow(Tier::Containers)).unwrap();
        config::change_policy(&[], &[Tier::Containers]).unwrap();
        assert_eq!(
            apply(&old, "admin".into(), allow(Tier::Containers)).unwrap_err(),
            STALE
        );
        assert!(!config::load_policy().unwrap().allows(Tier::Containers));
        change(allow(Tier::Containers)).unwrap();
        change(Operation::Exclude {
            path: "/clients".into(),
        })
        .unwrap();
        assert_eq!(
            change(Operation::Folders).unwrap().unwrap().excluded,
            ["/clients"]
        );
        let before = snapshot().unwrap().1.revision;
        config::change_policy(&[], &[Tier::Management]).unwrap();
        assert!(apply(&before, "admin".into(), Operation::Folders).is_err());
        assert!(
            change(Operation::Include {
                path: "/clients".into()
            })
            .is_err()
        );
        assert!(
            std::fs::read_to_string(audit::audit_log_path())
                .unwrap()
                .contains("admin")
        );
    }
}
