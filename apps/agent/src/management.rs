use std::os::unix::fs::MetadataExt;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::audit::{self, AuditEntry};
use crate::config;
use crate::local_settings::{Change, STALE};
use crate::policy::{self, AgentPolicy};
use crate::protocol::Tier;
use crate::{private_folders, transfer::access};

pub const WARNING: &str = "Hub admins can turn permissions on or off, including ones that delete work or Docker volumes. They can also see and change this machine's excluded and shared folders, and choose the folders it shows in the Library.";
const LOCAL: &str = "This machine doesn't allow dashboard management.";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    revision: String,
    has_send: bool,
    has_receive: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    has_library: bool,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Folders {
    excluded: Vec<String>,
    send: Vec<String>,
    receive: Vec<String>,
    library: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "_tag", deny_unknown_fields)]
pub enum Operation {
    Folders,
    Permission { tier: Tier, allow: bool },
    Exclude { path: String },
    Include { path: String },
    RemoveTransferFolder { path: String, receive: bool },
    ShowInLibrary { path: String },
    HideFromLibrary { path: String },
}

pub fn enabled() -> bool {
    policy::load_policy().is_ok_and(|p| p.allows(Tier::Management))
}

#[derive(PartialEq, Eq)]
struct Version {
    files: [Option<(u64, i64, i64)>; 4],
    revision: String,
}

static CURRENT: Mutex<Option<Version>> = Mutex::new(None);

fn revision() -> String {
    let files = [
        policy::policy_path(),
        private_folders::list_path(),
        access::file(),
        crate::library_folders::shared::file(),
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

pub fn snapshot() -> Result<(AgentPolicy, Option<Status>), config::ConfigUnavailable> {
    let Some(_lock) = policy::try_lock_policy() else {
        return policy::load_policy().map(|policy| (policy, None));
    };
    let policy = policy::load_policy()?;
    let transfers = policy
        .allows(Tier::Management)
        .then(access::read)
        .and_then(Result::ok);
    let has = |tier| {
        transfers
            .as_ref()
            .is_some_and(|s| !s.roots(tier).is_empty())
    };
    let status = Status {
        revision: revision(),
        has_send: has(Tier::Send),
        has_receive: has(Tier::Receive),
        has_library: policy.allows(Tier::Management)
            && crate::library_folders::shared::read().is_ok_and(|shared| !shared.is_empty()),
    };
    Ok((policy, Some(status)))
}

fn check(expected: &str, operation: &Operation) -> Result<(), String> {
    if let Operation::Permission {
        tier: Tier::Management,
        ..
    } = operation
    {
        return Err("Only the machine can change dashboard management.".into());
    }
    let policy = policy::load_policy().map_err(|e| e.message)?;
    if !policy.allows(Tier::Management) {
        return Err(LOCAL.into());
    }
    if expected != revision() {
        return Err(STALE.into());
    }
    Ok(())
}

fn folders() -> Result<Folders, String> {
    let settings = access::configured()?;
    let paths = |tier| {
        settings
            .iter()
            .flat_map(|s| s.roots(tier))
            .map(|r| r.path.clone())
            .collect()
    };
    Ok(Folders {
        excluded: private_folders::load().map_err(|e| e.message)?.paths(),
        send: paths(Tier::Send),
        receive: paths(Tier::Receive),
        library: crate::library_folders::shared::read()?.roots(),
    })
}

fn change(operation: &Operation) -> Result<Option<Change>, String> {
    Ok(Some(match operation {
        Operation::Folders => return Ok(None),
        Operation::Permission { tier, allow } => Change::permission(*tier, *allow)?,
        Operation::Exclude { path } => Change::exclude(path)?,
        Operation::Include { path } => Change::Include { path: path.clone() },
        Operation::RemoveTransferFolder { path, receive } => Change::RemoveTransferFolder {
            path: path.clone(),
            tier: if *receive { Tier::Receive } else { Tier::Send },
        },
        Operation::ShowInLibrary { path } => Change::show_in_library(path)?,
        Operation::HideFromLibrary { path } => Change::HideFromLibrary { path: path.clone() },
    }))
}

pub fn apply(
    expected: &str,
    actor: String,
    operation: Operation,
) -> Result<Option<Folders>, String> {
    check(expected, &operation)?;
    let change = change(&operation)?;
    let _lock = policy::lock_policy().map_err(|e| e.message)?;
    check(expected, &operation)?;
    let Some(change) = change else {
        return folders().map(Some);
    };
    change.save_locked()?;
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
        let change = |op| apply(&snapshot().unwrap().1.unwrap().revision, "admin".into(), op);
        let allow = |tier| Operation::Permission { tier, allow: true };
        assert!(!enabled());
        {
            let _lock = policy::lock_policy().unwrap();
            let (policy, settings) = snapshot().unwrap();
            assert!(policy.allows(Tier::Git));
            assert!(settings.is_none());
        }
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
        let deny = |tier| Operation::Permission { tier, allow: false };
        for tier in Tier::ALL {
            assert!(change(deny(tier)).is_err());
            assert!(change(allow(tier)).is_err());
        }
        assert!(policy::load_policy().unwrap().allows(Tier::Git));
        policy::change_policy(&[Tier::Management], &[]).unwrap();
        assert!(change(allow(Tier::Management)).is_err());
        assert!(change(deny(Tier::Management)).is_err());
        change(deny(Tier::Git)).unwrap();
        assert!(!policy::load_policy().unwrap().allows(Tier::Git));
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
        let old = snapshot().unwrap().1.unwrap().revision;
        apply(&old, "admin".into(), allow(Tier::Containers)).unwrap();
        policy::change_policy(&[], &[Tier::Containers]).unwrap();
        assert_eq!(
            apply(&old, "admin".into(), allow(Tier::Containers)).unwrap_err(),
            STALE
        );
        assert!(!policy::load_policy().unwrap().allows(Tier::Containers));
        change(allow(Tier::Containers)).unwrap();
        let home = crate::paths::home();
        let clients = crate::paths::join(&home, "clients");
        let acme = crate::paths::join(&clients, "acme");
        std::fs::create_dir_all(&acme).unwrap();
        let exclude = |path: &str| change(Operation::Exclude { path: path.into() });
        let excluded = || change(Operation::Folders).unwrap().unwrap().excluded;
        for path in [
            format!("{clients}/acne"),
            format!("{acme} "),
            crate::paths::join(&home, "unmounted/work"),
        ] {
            let problem = exclude(&path).unwrap_err();
            assert!(problem.contains("Check the path"), "{path:?} {problem}");
            assert!(
                problem.contains("fleetfrog agent deny sessions"),
                "{problem}"
            );
        }
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&clients, std::fs::Permissions::from_mode(0o000)).unwrap();
        let inaccessible = std::fs::metadata(&acme).is_err().then(|| exclude(&acme));
        std::fs::set_permissions(&clients, std::fs::Permissions::from_mode(0o700)).unwrap();
        if let Some(result) = inaccessible {
            let problem = result.unwrap_err();
            assert!(problem.contains("couldn't check"), "{problem}");
            assert!(excluded().is_empty());
        }
        exclude(&clients).unwrap();
        assert_eq!(excluded(), [clients.as_str()]);
        exclude(&acme).unwrap();
        assert!(change(Operation::Include { path: acme.clone() }).is_err());
        assert_eq!(excluded(), [clients.as_str(), acme.as_str()]);
        change(Operation::Include { path: clients }).unwrap();
        assert_eq!(excluded(), [acme]);

        let original = crate::paths::join(&home, "original");
        let other = crate::paths::join(&home, "other");
        let alias = crate::paths::join(&home, "alias");
        std::fs::create_dir(&original).unwrap();
        std::fs::create_dir(&other).unwrap();
        std::os::unix::fs::symlink(&original, &alias).unwrap();
        exclude(&alias).unwrap();
        let saved = std::fs::read(private_folders::list_path()).unwrap();
        std::fs::remove_file(&alias).unwrap();
        std::os::unix::fs::symlink(&other, &alias).unwrap();
        assert!(exclude(&alias).is_err());
        assert_eq!(std::fs::read(private_folders::list_path()).unwrap(), saved);
        exclude(&original).unwrap();
        change(Operation::Include {
            path: alias.clone(),
        })
        .unwrap();
        let remaining = change(Operation::Folders).unwrap().unwrap().excluded;
        assert!(remaining.contains(&original));
        assert!(!remaining.contains(&alias));

        config::save_agent_config(&config::AgentConfig {
            machine_id: "00000000-0000-4000-8000-000000000001".into(),
            token: "test".into(),
            agent_url: "http://localhost".into(),
            certificate_pem: None,
        })
        .unwrap();
        let folder = crate::paths::join(&crate::paths::home(), "Transfers");
        std::fs::create_dir(&folder).unwrap();
        access::set_up(access::Group::New, &[(Tier::Receive, folder)]).unwrap();
        let folders = change(Operation::Folders).unwrap().unwrap();
        assert_eq!(folders.receive.len(), 1);
        change(deny(Tier::Receive)).unwrap();
        assert!(access::allowed(Tier::Receive).is_err());
        change(allow(Tier::Receive)).unwrap();
        assert!(access::allowed(Tier::Receive).is_ok());
        change(Operation::RemoveTransferFolder {
            path: folders.receive[0].clone(),
            receive: true,
        })
        .unwrap();
        assert!(!policy::load_policy().unwrap().allows(Tier::Receive));
        assert!(change(allow(Tier::Receive)).is_err());
        let project = folders.receive[0].clone();
        let dist = crate::paths::join(&project, "dist");
        std::fs::create_dir(&dist).unwrap();
        std::fs::write(crate::paths::join(&project, "package.json"), "{}").unwrap();
        access::set_up(
            access::Group::Current,
            &[(Tier::Send, project.clone()), (Tier::Send, dist.clone())],
        )
        .unwrap();
        change(Operation::RemoveTransferFolder {
            path: dist,
            receive: false,
        })
        .unwrap();
        assert_eq!(
            change(Operation::Folders).unwrap().unwrap().send,
            vec![project]
        );
        assert!(std::path::Path::new(&folders.receive[0]).is_dir());
        let before = snapshot().unwrap().1.unwrap().revision;
        policy::change_policy(&[], &[Tier::Management]).unwrap();
        assert!(apply(&before, "admin".into(), Operation::Folders).is_err());
        assert!(change(deny(Tier::Containers)).is_err());
        assert!(policy::load_policy().unwrap().allows(Tier::Containers));
        assert!(
            change(Operation::Include {
                path: "/clients".into()
            })
            .is_err()
        );
        assert!(
            audit::SAVED_IN_TESTS
                .lock()
                .unwrap()
                .iter()
                .any(|line| line.contains("admin"))
        );
    }
}
