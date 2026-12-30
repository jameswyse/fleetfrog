use std::{
    fs::{self, File},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::Path,
};

use serde::{Deserialize, Serialize};

use crate::{config, files::replace_private, paths, protocol::Tier};

use super::folders::{directory, protected_directory};
use super::identity::{Identity, create_code};

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Root {
    pub path: String,
    device: u64,
    inode: u64,
}

impl Root {
    pub fn open(&self) -> Result<File, String> {
        let file = directory(
            &File::open("/").map_err(|_| UNAVAILABLE)?,
            self.path.trim_start_matches('/'),
            false,
        )
        .map_err(|_| UNAVAILABLE)?;
        let m = file.metadata().map_err(|_| UNAVAILABLE)?;
        if (m.dev(), m.ino()) != (self.device, self.inode) {
            return Err(UNAVAILABLE.into());
        }
        Ok(file)
    }

    pub fn new(path: &str) -> Result<Self, String> {
        let resolved = fs::canonicalize(path).map_err(|_| UNAVAILABLE)?;
        let path = resolved.to_str().ok_or(UNAVAILABLE)?;
        let home = paths::home();
        let config = fs::canonicalize(config::config_directory())
            .unwrap_or_else(|_| config::config_directory().into());
        let inside = resolved
            .strip_prefix(&home)
            .unwrap_or(&resolved)
            .to_str()
            .ok_or(UNAVAILABLE)?;
        if path == "/"
            || Path::new(&home).starts_with(path)
            || protected_directory(inside.trim_start_matches('/'))
            || resolved.starts_with(&config)
            || config.starts_with(&resolved)
        {
            return Err("Choose a dedicated transfer folder outside private settings.".into());
        }
        let m = resolved.metadata().map_err(|_| UNAVAILABLE)?;
        if !m.is_dir() {
            return Err(UNAVAILABLE.into());
        }
        Ok(Self {
            path: path.to_string(),
            device: m.dev(),
            inode: m.ino(),
        })
    }
}

#[derive(Serialize, Deserialize)]
pub struct Settings {
    pub identity: Identity,
    send: Vec<Root>,
    receive: Vec<Root>,
}

const UNAVAILABLE: &str = "Check that the transfer folder exists and hasn't moved.";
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
    if !config::load_policy().is_ok_and(|policy| policy.allows(tier)) {
        return Err(format!(
            "This machine doesn't allow {}. Check its file transfer settings.",
            tier.as_str()
        ));
    }
    read()
}

impl Settings {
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
            .find(|root| paths::is_within(&path, &root.path))
            .ok_or("Choose an allowed transfer folder.")?;
        let sub = path[root.path.len()..]
            .strip_prefix('/')
            .unwrap_or_default();
        if !sub.is_empty() && protected_directory(sub) {
            return Err("Choose a folder outside private files.".into());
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
        roots.retain(|r| r.path != root.path);
        roots.push(root);
        Ok(())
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

fn default_inbox() -> Result<String, String> {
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
    let _lock = config::lock_policy().map_err(|e| e.message)?;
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
            .filter(|r| {
                resolved == r.path
                    || paths::is_below(&resolved, &r.path)
                        && !protected_directory(&resolved[r.path.len() + 1..])
            })
            .max_by_key(|r| r.path.len())
            && config::load_policy()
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

fn configured() -> Result<Option<Settings>, String> {
    fs::exists(file())
        .map_err(|_| SETUP)?
        .then(read)
        .transpose()
}

fn listing(settings: Option<&Settings>, code: Option<String>) -> serde_json::Value {
    let paths = |tier| {
        settings
            .into_iter()
            .flat_map(|s| s.roots(tier))
            .map(|r| &r.path)
            .collect::<Vec<_>>()
    };
    serde_json::json!({"code":code,"send":paths(Tier::Send),"receive":paths(Tier::Receive)})
}

pub fn setup(args: &[String]) -> Result<serde_json::Value, String> {
    if args.is_empty() {
        return Ok(listing(configured()?.as_ref(), None));
    }
    let mut folders = Vec::new();
    let mut join = false;
    let mut new = false;
    let mut args = args.iter().peekable();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--join" => join = true,
            "--new" => new = true,
            "--send" | "--receive" => {
                let tier = if arg == "--send" {
                    Tier::Send
                } else {
                    Tier::Receive
                };
                let folder = if let Some(path) = args.next_if(|s| !s.starts_with('-')) {
                    crate::full_path(path).map_err(|_| UNAVAILABLE)?
                } else if tier == Tier::Receive {
                    default_inbox()?
                } else {
                    return Err("Give a folder after --send.".into());
                };
                folders.push((tier, folder));
            }
            _ => return Err(
                "Use fleetfrog agent files [--join | --new] [--send folder] [--receive [folder]]."
                    .into(),
            ),
        }
    }
    if join && new {
        return Err("Choose either --join or --new.".into());
    }
    let machine = config::load_agent_config()
        .map_err(|e| e.message)?
        .ok_or("Pair this machine first.")?
        .machine_id;
    let joined = if join {
        let code = if std::io::IsTerminal::is_terminal(&std::io::stdin()) {
            rpassword::prompt_password("Transfer group code: ").map_err(|e| e.to_string())?
        } else {
            let mut line = String::new();
            std::io::stdin()
                .read_line(&mut line)
                .map_err(|e| e.to_string())?;
            line.trim().to_owned()
        };
        Some(code)
    } else {
        None
    };
    let lock = config::lock_policy().map_err(|e| e.message)?;
    let existing = configured()?;
    let created = if !join && (new || existing.is_none()) {
        Some(create_code()?)
    } else {
        None
    };
    let mut settings = if let Some(code) = joined.as_ref().or(created.as_ref()) {
        let identity = Identity::join(machine, code)?;
        if let Some(previous) = existing {
            Settings {
                identity,
                ..previous
            }
        } else {
            Settings {
                identity,
                send: Vec::new(),
                receive: Vec::new(),
            }
        }
    } else {
        existing.ok_or(SETUP)?
    };
    let mut allow = Vec::new();
    for (tier, folder) in folders {
        settings.allow(tier, &folder)?;
        allow.push(tier);
    }
    save(&settings)?;
    drop(lock);
    if !allow.is_empty() {
        config::change_policy(&allow, &[]).map_err(|e| e.message)?;
    }
    Ok(listing(Some(&settings), created))
}
