use crate::library_folders::shared::{self, Chooser, Removal};
use crate::policy;
use crate::private_folders::{self, PrivateFolder};
use crate::protocol::Tier;
use crate::transfer::access;

pub const STALE: &str = "The settings changed. Check them and try again.";

pub enum Change {
    Permission { tier: Tier, allow: bool },
    Exclude(PrivateFolder),
    Include { path: String },
    RemoveTransferFolder { path: String, tier: Tier },
    ShowInLibrary { path: String },
    HideFromLibrary { path: String },
}

impl Change {
    pub fn permission(tier: Tier, allow: bool) -> Result<Self, String> {
        if allow && matches!(tier, Tier::Send | Tier::Receive) {
            let settings = access::read()?;
            if settings.roots(tier).is_empty() {
                return Err("Add a transfer folder on the machine first.".into());
            }
            for root in settings.roots(tier) {
                root.open()?;
            }
        }
        if allow && tier == Tier::LibraryFolders && shared::read()?.is_empty() {
            return Err("Choose a folder to show first.".into());
        }
        Ok(Self::Permission { tier, allow })
    }

    pub fn exclude(path: &str) -> Result<Self, String> {
        if !path.starts_with('/')
            || path.contains('\0')
            || crate::paths::resolve("/", path) != path
            || !private_folders::is_folder_or_missing(path)
        {
            return Err("Enter a full folder path on this machine.".into());
        }
        if private_folders::is_missing(path).map_err(|_| {
            "The agent couldn't check this folder. Check the permissions on its parent folders."
        })? {
            return Err("Folder not found. Check the path. If the drive is disconnected, run fleetfrog agent deny sessions <folder> on the machine.".into());
        }
        Ok(Self::Exclude(private_folders::named(path)))
    }

    pub fn show_in_library(path: &str) -> Result<Self, String> {
        if !path.starts_with('/') || path.contains('\0') || crate::paths::resolve("/", path) != path
        {
            return Err("Enter a full folder path on this machine.".into());
        }
        Ok(Self::ShowInLibrary { path: path.into() })
    }

    pub fn save_locked(self) -> Result<(), String> {
        match self {
            Self::Permission { tier, allow } => {
                let policy = policy::load_policy().map_err(|e| e.message)?;
                let feature = match tier {
                    Tier::ContainerControl | Tier::ContainerCleanup => {
                        Some((Tier::Containers, "Turn on “Show containers” first."))
                    }
                    Tier::Git | Tier::Cleanup => {
                        Some((Tier::Repositories, "Turn on “Show repos” first."))
                    }
                    _ => None,
                };
                if allow
                    && let Some((feature, problem)) = feature
                    && !policy.allows(feature)
                {
                    return Err(problem.into());
                }
                set(tier, allow)
            }
            Self::Exclude(folder) => {
                if private_folders::keep_locked(folder).map_err(|e| e.message)? {
                    Ok(())
                } else {
                    Err("This path is already listed. If it points somewhere else, exclude the new destination too.".into())
                }
            }
            Self::Include { path } => private_folders::remove_exclusion_locked(&path),
            Self::RemoveTransferFolder { path, tier } => {
                policy::load_policy().map_err(|e| e.message)?;

                let mut settings = access::read()?;
                if !settings.roots(tier).iter().any(|root| root.path == path) {
                    return Err(STALE.into());
                }
                if let Some(root) = settings.covering_parent(tier, &path) {
                    return Err(format!(
                        "This folder is also shared through {}. Remove that folder first.",
                        root.path
                    ));
                }
                settings.remove(tier, &path)?;
                if settings.roots(tier).is_empty() {
                    set(tier, false)?;
                }
                Ok(())
            }
            Self::ShowInLibrary { path } => {
                shared::allow_locked(Some(&path), Chooser::Hub)?;
                set(Tier::LibraryFolders, true)
            }
            Self::HideFromLibrary { path } => match shared::deny_locked(&path)? {
                Removal::Removed => Ok(()),
                Removal::Emptied => set(Tier::LibraryFolders, false),
                Removal::Covered(parent) => Err(format!(
                    "This folder is shown through {parent}. Remove that folder instead."
                )),
            },
        }
    }
}

fn set(tier: Tier, allow: bool) -> Result<(), String> {
    let tiers = [tier];
    let (on, off): (&[Tier], &[Tier]) = if allow { (&tiers, &[]) } else { (&[], &tiers) };
    policy::change_locked(on, off)
        .map(drop)
        .map_err(|e| e.message)
}
