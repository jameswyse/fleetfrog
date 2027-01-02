use std::{
    fs::{self, File},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::Path,
};

use serde::{Deserialize, Serialize};

use crate::checkout_disks::{NetworkShare, network_share};
use crate::{
    config,
    files::{refuse_linked_settings, replace_private},
    paths, policy,
    protocol::Tier,
};

use super::folders::{absolute_directory, inside_build_folder, protected};
use super::identity::{Identity, create_code};

fn private_root(path: &str) -> bool {
    protected(path) || legacy_path(path) || key_file(path)
}

pub(super) fn legacy_path(path: &str) -> bool {
    path.split('/').any(secret)
        || path
            .rsplit_once('/')
            .is_some_and(|(parents, _)| parents.split('/').any(key_file))
}

pub(crate) fn secret(part: &str) -> bool {
    let lower = part.to_lowercase();
    let name = ["-wal", "-shm", "-journal"]
        .into_iter()
        .find_map(|suffix| lower.strip_suffix(suffix))
        .unwrap_or(&lower);
    name.starts_with('.')
        || name.starts_with("id_")
        || name.starts_with("fleetfrog-") && name.ends_with(".json")
        || matches!(
            name,
            "agent.json"
                | "client.json"
                | "transfers.json"
                | "policy.json"
                | "auth.json"
                | "auth.toml"
                | "auth.yaml"
                | "auth.yml"
                | "oauth.json"
                | "access_token"
                | "token"
                | "secrets"
                | "shadow"
                | "passwd"
                | "keychain"
                | "login.keyring"
                | "identity"
                | "netrc"
                | "key.json"
                | "azureprofile.json"
                | "login data for account"
                | "web data"
                | "cookies.binarycookies"
                | "keyring"
                | "keyrings"
                | "oauth_tokens.json"
                | "client_secret.json"
                | "access_tokens.json"
                | "credentials"
                | "credentials.json"
                | "credentials.db"
                | "cookies"
                | "cookies.sqlite"
                | "login data"
                | "logins.json"
                | "key4.db"
                | "keychains"
                | "secrets.json"
                | "token.json"
                | "tokens.json"
                | "passwords.csv"
                | "application_default_credentials.json"
                | "authorized_keys"
                | "hosts.yml"
                | "kubeconfig"
                | "private-key"
                | "git~1"
        )
        || [
            "pem",
            "der",
            "kdb",
            "keyring",
            "jwk",
            "jwks",
            "agekey",
            "keytab",
            "pkcs8",
            "pkcs12",
            "p8",
            "p12",
            "pfx",
            "ppk",
            "jks",
            "kdbx",
            "keystore",
            "keychain",
            "keychain-db",
            "ovpn",
            "gpg",
            "asc",
        ]
        .iter()
        .any(|suffix| name.rsplit_once('.').is_some_and(|(_, ext)| ext == *suffix))
        || name.contains("credential")
        || name.contains("password")
        || name.contains("client_secret")
        || name.contains("private-key")
        || name.starts_with("ssh_host_")
        || name.starts_with("secrets.")
        || name.contains("private_key")
        || name.contains("service-account")
}

pub(crate) fn key_file(name: &str) -> bool {
    name.rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("key"))
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Root {
    pub path: String,
    device: u64,
    inode: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    share: Option<NetworkShare>,
}

fn linked_settings(config: &Path, root: &Path) -> std::io::Result<bool> {
    let entries = match fs::read_dir(config) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_symlink()
            && entry
                .path()
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
        {
            let target = config.join(fs::read_link(entry.path())?);
            let resolved =
                paths::resolve_existing(target.to_str().ok_or(std::io::ErrorKind::InvalidData)?)?;
            if Path::new(&resolved).starts_with(root) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

impl Root {
    fn matches(&self, device: u64, inode: u64, share: Option<NetworkShare>) -> bool {
        self.inode == inode
            && match &self.share {
                Some(expected) => share.as_ref() == Some(expected),
                None => self.device == device,
            }
    }

    pub(super) fn checked_directory(&self, config: &Path) -> Result<File, String> {
        if linked_settings(config, Path::new(&self.path)).map_err(|_| UNAVAILABLE)? {
            return Err("Move linked FleetFrog settings outside the shared folder.".into());
        }
        absolute_directory(&self.path).map_err(|_| UNAVAILABLE.into())
    }

    pub fn open(&self) -> Result<File, String> {
        let file = self.checked_directory(Path::new(&config::config_directory()))?;
        let m = file.metadata().map_err(|_| UNAVAILABLE)?;
        let share = self.share.as_ref().and_then(|_| network_share(&self.path));
        if !self.matches(m.dev(), m.ino(), share) {
            return Err(UNAVAILABLE.into());
        }
        Ok(file)
    }

    pub fn new(path: &str) -> Result<Self, Refused> {
        let resolved = fs::canonicalize(path).map_err(|_| Refused::Unavailable)?;
        let path = resolved.to_str().ok_or(Refused::Unavailable)?;
        let home = paths::home();
        let config = fs::canonicalize(config::config_directory())
            .unwrap_or_else(|_| config::config_directory().into());
        let inside = resolved
            .strip_prefix(&home)
            .unwrap_or(&resolved)
            .to_str()
            .ok_or(Refused::Unavailable)?;
        if path == "/"
            || Path::new(&home).starts_with(path)
            || private_root(inside.trim_start_matches('/'))
            || resolved.starts_with(&config)
            || config.starts_with(&resolved)
        {
            return Err(Refused::Private);
        }
        let m = resolved.metadata().map_err(|_| Refused::Unavailable)?;
        if !m.is_dir() {
            return Err(Refused::Unavailable);
        }
        Ok(Self {
            path: path.to_string(),
            device: m.dev(),
            inode: m.ino(),
            share: network_share(path),
        })
    }
}

#[derive(Debug)]
pub enum Refused {
    Unavailable,
    Private,
}

impl From<Refused> for String {
    fn from(refused: Refused) -> Self {
        match refused {
            Refused::Unavailable => UNAVAILABLE.into(),
            Refused::Private => {
                "Choose a dedicated transfer folder outside private settings.".into()
            }
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct Settings {
    pub identity: Identity,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    send: Vec<Root>,
    receive: Vec<Root>,
}

const UNAVAILABLE: &str = "Check that the transfer folder exists and hasn't moved.";
const NOT_LINKED: &str = "This machine isn't linked to any others.";
const NO_CODE: &str = "This machine didn't save its linking code. Run fleetfrog agent files --code on another linked machine, or run fleetfrog agent files --new here and link the others again.";
const SETUP: &str = "Run fleetfrog agent files --help on this machine for setup options.";

pub fn file() -> String {
    paths::join(&config::config_directory(), "transfers.json")
}

pub fn read() -> Result<Settings, String> {
    serde_json::from_slice(&fs::read(file()).map_err(|_| SETUP)?).map_err(|_| SETUP.into())
}

fn save(settings: &Settings) -> Result<(), String> {
    replace_private(&file(), &serde_json::to_vec(settings).map_err(|_| SETUP)?)
        .map_err(|e| e.to_string())
}

pub fn allowed(tier: Tier) -> Result<Settings, String> {
    if !policy::load_policy().is_ok_and(|policy| policy.allows(tier)) {
        return Err(format!(
            "This machine doesn't allow {}. Check its file transfer settings.",
            tier.as_str()
        ));
    }
    let settings = read()?;
    if !settings.is_for_this_pairing() {
        return Err("Link this machine again before transferring files.".into());
    }
    Ok(settings)
}

impl Settings {
    pub fn is_for_this_pairing(&self) -> bool {
        paired_machine().is_ok_and(|machine| machine == self.identity.machine)
    }

    pub fn code(&self) -> Result<&str, String> {
        self.code.as_deref().ok_or_else(|| NO_CODE.into())
    }

    pub fn roots(&self, tier: Tier) -> &[Root] {
        if tier == Tier::Send {
            &self.send
        } else {
            &self.receive
        }
    }

    pub fn folder(&self, tier: Tier, folder: &str) -> Result<(Root, String), String> {
        let roots = self.roots(tier);
        let first = roots.first().ok_or(SETUP)?;
        let path = if folder == "." || folder.is_empty() {
            first.path.clone()
        } else if folder.starts_with('/') {
            folder.into()
        } else {
            format!("{}/{folder}", first.path)
        };
        let root = roots
            .iter()
            .filter(|root| paths::is_within(&path, &root.path))
            .max_by_key(|root| root.path.len())
            .ok_or("Choose an allowed transfer folder.")?;
        let sub = path[root.path.len()..]
            .strip_prefix('/')
            .unwrap_or_default();
        if !sub.is_empty() && protected(sub) {
            return Err("Choose an allowed folder outside .git.".into());
        }
        Ok((root.clone(), sub.into()))
    }

    fn roots_mut(&mut self, tier: Tier) -> &mut Vec<Root> {
        if tier == Tier::Send {
            &mut self.send
        } else {
            &mut self.receive
        }
    }

    fn allow(&mut self, tier: Tier, folder: &str) -> Result<(), String> {
        let root = Root::new(folder)?;
        let roots = self.roots_mut(tier);
        if let Some(existing) = roots.iter_mut().find(|r| r.path == root.path) {
            *existing = root;
        } else {
            roots.push(root);
        }
        Ok(())
    }

    pub fn covering_parent(&self, tier: Tier, path: &str) -> Option<&Root> {
        self.roots(tier)
            .iter()
            .filter(|root| {
                if !paths::is_below(path, &root.path) {
                    return false;
                }
                let relative = &path[root.path.len() + 1..];
                !protected(relative) && (tier != Tier::Send || !inside_build_folder(root, relative))
            })
            .max_by_key(|root| root.path.len())
    }

    pub fn remove(&mut self, tier: Tier, folder: &str) -> Result<bool, String> {
        let roots = self.roots_mut(tier);
        let old = roots.len();
        roots.retain(|r| r.path != folder);
        if old == roots.len() {
            return Ok(false);
        }
        save(self)?;
        Ok(true)
    }
}

pub fn default_inbox() -> Result<String, String> {
    let path = paths::join(&paths::home(), "FleetFrog Inbox");
    match fs::DirBuilder::new().mode(0o700).create(&path) {
        Ok(()) => {}
        Err(e)
            if e.kind() == std::io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir()) => {}
        Err(e) => return Err(e.to_string()),
    }
    Ok(path)
}

pub enum Change {
    SetTier,
    Removed,
    Covered(String),
}

pub fn change(tier: Tier, folder: Option<&str>, add: bool) -> Result<Change, String> {
    let _lock = policy::lock_policy().map_err(|e| e.message)?;
    let mut settings = read()?;
    if let Some(path) = folder
        && !add
    {
        let mut removed = settings.remove(tier, path)?;
        if !removed && let Ok(parent) = paths::resolve_existing(&paths::dirname(path)) {
            let entry = paths::join(&parent, &paths::basename(path));
            removed = settings.remove(tier, &entry)?;
        }
        if removed && settings.roots(tier).is_empty() {
            return Ok(Change::SetTier);
        }
        let check_failed = |removed: bool, reason: &str| {
            if removed {
                format!(
                    "Removed the folder from the {} list, but couldn't check whether it's still shared. {reason}",
                    tier.as_str()
                )
            } else {
                reason.to_owned()
            }
        };
        let resolved =
            paths::resolve_existing(path).map_err(|_| check_failed(removed, UNAVAILABLE))?;
        let removed = removed || settings.remove(tier, &resolved)?;
        if let Some(parent) = settings
            .roots(tier)
            .iter()
            .find(|r| r.path == resolved)
            .or_else(|| settings.covering_parent(tier, &resolved))
            && policy::load_policy()
                .map_err(|e| check_failed(removed, &e.message))?
                .allows(tier)
        {
            return Ok(Change::Covered(parent.path.clone()));
        }
        if !removed {
            return Err("That folder isn't in the transfer list.".into());
        }
        return Ok(if settings.roots(tier).is_empty() {
            Change::SetTier
        } else {
            Change::Removed
        });
    }
    if let Some(path) = folder {
        settings.allow(tier, path)?;
    } else if settings.roots(tier).is_empty() {
        if tier == Tier::Send {
            return Err("Give a folder to send from.".into());
        }
        settings.allow(tier, &default_inbox()?)?;
    }
    save(&settings)?;
    Ok(Change::SetTier)
}

pub fn configured() -> Result<Option<Settings>, String> {
    fs::exists(file())
        .map_err(|_| SETUP)?
        .then(read)
        .transpose()
}

pub enum Group {
    Current,
    New,
    Join(String),
}

pub struct Joined {
    pub settings: Settings,
    pub new_code: Option<String>,
}

pub fn paired_machine() -> Result<String, String> {
    config::load_agent_config()
        .map_err(|e| e.message)?
        .map(|config| config.machine_id)
        .ok_or_else(|| "Pair this machine first.".into())
}

pub fn set_up(group: Group, folders: &[(Tier, String)]) -> Result<Joined, String> {
    let machine = paired_machine()?;
    let _lock = policy::lock_policy().map_err(|e| e.message)?;
    let existing = configured()?;
    let new_code = match &group {
        Group::New => Some(create_code()?),
        Group::Current if existing.is_none() => Some(create_code()?),
        Group::Current | Group::Join(_) => None,
    };
    let code = match group {
        Group::Join(code) => Some(code),
        Group::Current | Group::New => new_code.clone(),
    };
    let mut settings = match (code, existing) {
        (Some(code), existing) => {
            let identity = Identity::join(machine, &code)?;
            let (send, receive) = existing.map(|s| (s.send, s.receive)).unwrap_or_default();
            Settings {
                identity,
                code: Some(code),
                send,
                receive,
            }
        }
        (None, Some(existing)) => existing,
        (None, None) => return Err(SETUP.into()),
    };
    for (tier, folder) in folders {
        settings.allow(*tier, folder)?;
    }
    save(&settings)?;
    if !folders.is_empty() {
        let tiers: Vec<Tier> = folders.iter().map(|(tier, _)| *tier).collect();
        policy::change_locked(&tiers, &[]).map_err(|e| e.message)?;
    }
    Ok(Joined { settings, new_code })
}

pub fn link_group() -> Option<String> {
    let settings = linked().ok()?;

    settings
        .is_for_this_pairing()
        .then(|| settings.identity.group())?
}

pub fn linked() -> Result<Settings, String> {
    configured()?.ok_or_else(|| NOT_LINKED.into())
}

pub fn linking_code() -> Result<String, String> {
    linked()?.code().map(ToOwned::to_owned)
}

pub fn unlink() -> Result<(), String> {
    let _lock = policy::lock_policy().map_err(|e| e.message)?;
    if !fs::exists(file()).map_err(|_| SETUP)? {
        return Err(NOT_LINKED.into());
    }
    refuse_linked_settings(&file()).map_err(|e| e.to_string())?;
    policy::load_policy().map_err(|e| e.message)?;
    policy::change_locked(&[], &[Tier::Send, Tier::Receive]).map_err(|e| e.message)?;
    fs::remove_file(file()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_settings_cannot_be_sent_or_created_in_a_shared_folder() {
        let home = crate::test_support::Sandbox::new();
        let config = Path::new(&home.path("config")).to_owned();
        fs::create_dir(&config).unwrap();
        fs::create_dir(home.path("shared")).unwrap();
        let root = Root::new(&home.path("shared")).unwrap();
        assert!(root.checked_directory(&config).is_ok());
        std::os::unix::fs::symlink("../shared/settings", config.join("policy.json")).unwrap();
        assert!(root.checked_directory(&config).is_err());
        fs::write(home.path("shared/settings"), "{}").unwrap();
        assert!(root.checked_directory(&config).is_err());
    }

    #[test]
    fn explicitly_allowed_build_outputs_work_inside_a_shared_project() {
        use super::super::folders::Folder;
        let home = crate::test_support::Sandbox::new();
        let project = home.path("project");
        let dist = home.path("project/dist");
        fs::create_dir_all(&dist).unwrap();
        fs::write(home.path("project/package.json"), "{}").unwrap();
        fs::write(home.path("project/dist/app.zip"), "fixture").unwrap();
        let mut settings = Settings {
            identity: Identity::join(
                crate::actions::trash::random_uuid(),
                &create_code().unwrap(),
            )
            .unwrap(),
            code: None,
            send: vec![Root::new(&project).unwrap()],
            receive: vec![Root::new(&project).unwrap()],
        };
        assert!(Folder::new(&settings, Tier::Send, &dist).is_err());
        assert!(Folder::new(&settings, Tier::Receive, &dist).is_ok());
        let folders = Folder::new(&settings, Tier::Receive, &project)
            .unwrap()
            .list()
            .unwrap();
        assert_eq!(folders[0].name, "dist");
        settings.allow(Tier::Send, &dist).unwrap();
        settings.allow(Tier::Send, &project).unwrap();
        assert_eq!(settings.folder(Tier::Send, ".").unwrap().0.path, project);
        for _ in 0..2 {
            let list = Folder::new(&settings, Tier::Send, &dist)
                .unwrap()
                .list()
                .unwrap();
            assert_eq!(list[0].name, "app.zip");
            settings.send.reverse();
        }
    }

    #[test]
    fn only_the_same_network_share_and_folder_can_change_device() {
        let mut root: Root =
            serde_json::from_str(r#"{"path":"/data/shop","device":1,"inode":2}"#).unwrap();
        let share = NetworkShare {
            point: "/data".into(),
            source: "server:/first".into(),
            subtree: None,
        };
        assert!(root.matches(1, 2, None));
        assert!(!root.matches(3, 2, Some(share.clone())));
        root.share = Some(share.clone());
        assert!(root.matches(3, 2, Some(share.clone())));
        assert!(!root.matches(3, 4, Some(share.clone())));
        assert!(!root.matches(1, 2, None));
        assert!(!root.matches(
            1,
            2,
            Some(NetworkShare {
                source: "server:/second".into(),
                ..share
            })
        ));
    }

    #[test]
    fn roots_still_exclude_private_settings() {
        for name in [
            ".ssh",
            ".config/other",
            "data/.env",
            "credentials",
            "keychains",
            "agent.json",
            "transfers.json",
            "Login Data",
            "keys.key",
        ] {
            assert!(private_root(name), "{name}");
        }
    }
}
