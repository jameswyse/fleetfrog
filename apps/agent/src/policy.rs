use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use serde::{Deserialize, Serialize};

use crate::audit::{self, AuditEntry};
use crate::config::{
    ConfigUnavailable, check_pairing, config_directory, describe_io, read_optional,
    save_agent_config,
};
use crate::files::{create_private_folder, replace_private};
use crate::machine::suggest_discovery_roots;
use crate::pairing::{PairError, PairingInvite, check_invite, redeem};
use crate::paths;
use crate::protocol::Tier;

pub fn policy_path() -> String {
    paths::join(&config_directory(), "policy.json")
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloneRules {
    #[serde(default, deserialize_with = "restriction")]
    pub hosts: Option<Vec<String>>,
    #[serde(default, deserialize_with = "restriction")]
    pub destinations: Option<Vec<String>>,
}

fn restriction<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<Vec<String>>, D::Error> {
    Vec::deserialize(input).map(Some)
}

pub fn load_clone_rules() -> Result<CloneRules, &'static str> {
    let path = paths::join(&config_directory(), "clone.json");
    let unreadable = "This machine's clone.json policy can't be read.";
    let invalid = "Check the hosts and destinations lists in this machine's clone.json policy.";
    if std::fs::symlink_metadata(&path)
        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
    {
        return Ok(CloneRules::default());
    }
    let text = std::fs::read_to_string(path).map_err(|_| unreadable)?;
    if !text.trim_start().starts_with('{') {
        return Err(invalid);
    }
    serde_json::from_str(&text).map_err(|_| invalid)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentPolicy {
    pub allowed_tiers: Vec<Tier>,
}

impl AgentPolicy {
    pub fn allows(&self, tier: Tier) -> bool {
        self.allowed_tiers.contains(&tier)
    }
}

/// The policy file. It lists denied tiers as well as allowed ones, so a tier in neither is one
/// the owner hasn't decided, such as one added after the file was written. Tiers this agent
/// doesn't know, from a newer agent, are left out rather than making the file unreadable.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PolicyFile {
    allowed_tiers: Vec<String>,
    /// Absent from files written before it, when `git` and `cleanup` were the only tiers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    denied_tiers: Option<Vec<String>>,
}

/// The tiers that existed before the policy listed denied tiers. A file without that list denied
/// each of these it didn't allow.
const TIERS_BEFORE_DENIED_LIST: [Tier; 2] = [Tier::Git, Tier::Cleanup];

/// What the policy file says, with each undecided tier given its default.
struct ReadPolicy {
    policy: AgentPolicy,
    /// Tiers that took their default because the file didn't decide them.
    defaulted: Vec<Tier>,
    incomplete: bool,
}

fn known_tiers(names: &[String]) -> Vec<Tier> {
    names.iter().filter_map(|name| Tier::parse(name)).collect()
}

/// Decides every tier from the file, or from defaults when there is none. A denial wins over an
/// allowance of the same tier.
fn decide(file: Option<&PolicyFile>) -> ReadPolicy {
    let allowed = file
        .map(|file| known_tiers(&file.allowed_tiers))
        .unwrap_or_default();
    let denied = match file {
        None => Vec::new(),
        Some(PolicyFile {
            denied_tiers: Some(names),
            ..
        }) => known_tiers(names),
        Some(PolicyFile {
            denied_tiers: None, ..
        }) => TIERS_BEFORE_DENIED_LIST
            .into_iter()
            .filter(|tier| !allowed.contains(tier))
            .collect(),
    };
    let mut allowed_tiers = Vec::new();
    let mut defaulted = Vec::new();

    for tier in Tier::ALL {
        let decided = allowed.contains(&tier) || denied.contains(&tier);

        if !decided {
            defaulted.push(tier);
        }

        if !denied.contains(&tier)
            && (allowed.contains(&tier) || (!decided && tier.allowed_by_default()))
        {
            allowed_tiers.push(tier);
        }
    }

    ReadPolicy {
        incomplete: !defaulted.is_empty()
            || file.is_none_or(|file| {
                file.denied_tiers.is_none()
                    || file
                        .allowed_tiers
                        .iter()
                        .chain(file.denied_tiers.iter().flatten())
                        .any(|tier| tier == "t3code")
            }),
        policy: AgentPolicy { allowed_tiers },
        defaulted,
    }
}

fn read_policy() -> Result<ReadPolicy, ConfigUnavailable> {
    let file = policy_path();
    let Some(text) = read_optional(&file)? else {
        return Ok(decide(None));
    };
    let stored: PolicyFile = serde_json::from_str(&text).map_err(|_| ConfigUnavailable {
        path: file,
        message: "The saved policy is not valid.".into(),
    })?;

    Ok(decide(Some(&stored)))
}

/// The saved policy, with each tier it doesn't decide at its default. A damaged file fails rather
/// than guessing.
pub fn load_policy() -> Result<AgentPolicy, ConfigUnavailable> {
    let policy = read_policy()?.policy;
    check_pairing()?;
    Ok(policy)
}

pub fn may_show_repositories() -> bool {
    load_policy().is_ok_and(|policy| policy.allows(Tier::Repositories))
}

fn create_policy_lock(file: &str) -> std::io::Result<()> {
    let staged = format!("{file}.{}.tmp", crate::random_suffix());
    let handle = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&staged)?;
    let publish = handle
        .set_permissions(std::fs::Permissions::from_mode(0o600))
        .and_then(|()| std::fs::hard_link(&staged, file));
    std::fs::remove_file(&staged)?;
    match publish {
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        result => result,
    }
}

fn policy_lock_file() -> Result<std::fs::File, ConfigUnavailable> {
    let file = paths::join(&config_directory(), "policy.lock");
    let unavailable = |error: std::io::Error| ConfigUnavailable {
        path: file.clone(),
        message: describe_io(&error),
    };

    if !std::path::Path::new(&file)
        .try_exists()
        .map_err(unavailable)?
    {
        create_private_folder(&config_directory()).map_err(unavailable)?;
        create_policy_lock(&file).map_err(unavailable)?;
    }
    let handle = std::fs::OpenOptions::new()
        .write(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&file)
        .map_err(unavailable)?;
    Ok(handle)
}

pub fn try_lock_policy() -> Option<std::fs::File> {
    let handle = policy_lock_file().ok()?;
    handle.try_lock().ok()?;
    Some(handle)
}

pub fn lock_policy() -> Result<std::fs::File, ConfigUnavailable> {
    let handle = policy_lock_file()?;
    handle.lock().map_err(|error| ConfigUnavailable {
        path: paths::join(&config_directory(), "policy.lock"),
        message: describe_io(&error),
    })?;
    Ok(handle)
}

fn save_policy(policy: &AgentPolicy) -> Result<(), ConfigUnavailable> {
    let file = policy_path();
    let unavailable = |error: std::io::Error| ConfigUnavailable {
        path: file.clone(),
        message: describe_io(&error),
    };
    let names = |allowed: bool| {
        Tier::ALL
            .into_iter()
            .filter(|tier| policy.allows(*tier) == allowed)
            .map(|tier| tier.as_str().to_string())
            .collect()
    };
    let json = serde_json::to_string(&PolicyFile {
        allowed_tiers: names(true),
        denied_tiers: Some(names(false)),
    })
    .expect("the policy encodes as JSON");

    replace_private(&file, format!("{json}\n").as_bytes()).map_err(unavailable)
}

/// Records in the audit log the tiers that took their default in `policy`.
fn audit_defaults(defaulted: &[Tier], policy: &AgentPolicy) {
    if defaulted.is_empty() {
        return;
    }

    let (allowed_tiers, denied_tiers) = defaulted
        .iter()
        .partition::<Vec<Tier>, _>(|tier| policy.allows(**tier));

    audit::write(AuditEntry::PolicyDefaultsApplied {
        allowed_tiers,
        denied_tiers,
    });
}

/// Writes each tier the policy doesn't decide into it at its default, so a later change to that
/// default leaves this machine as it is. Returns the tiers that took their default.
pub fn record_policy_defaults() -> Result<Vec<Tier>, ConfigUnavailable> {
    let _lock = lock_policy()?;
    let read = read_policy()?;

    if read.incomplete {
        save_policy(&read.policy)?;
        audit_defaults(&read.defaulted, &read.policy);
    }

    Ok(read.defaulted)
}

pub struct PolicyChange {
    pub changed: bool,
    pub replaced_damaged: bool,
}

/// Allows and denies tiers, then saves and records the policy only if that changed it. A damaged
/// policy allows nothing, so the change starts from nothing and replaces it.
pub fn change_policy(allow: &[Tier], deny: &[Tier]) -> Result<PolicyChange, ConfigUnavailable> {
    let _lock = lock_policy()?;
    change_locked(allow, deny)
}

pub fn change_locked(allow: &[Tier], deny: &[Tier]) -> Result<PolicyChange, ConfigUnavailable> {
    let current = read_policy().ok();
    let replaced_damaged = current.is_none();
    let (policy, defaulted, incomplete) = match current {
        Some(read) => (read.policy, read.defaulted, read.incomplete),
        None => (
            AgentPolicy {
                allowed_tiers: Vec::new(),
            },
            Vec::new(),
            true,
        ),
    };
    let allowed_tiers: Vec<Tier> = Tier::ALL
        .into_iter()
        .filter(|tier| !deny.contains(tier) && (policy.allows(*tier) || allow.contains(tier)))
        .collect();
    let changed = replaced_damaged || allowed_tiers != policy.allowed_tiers;

    // Saving also records any defaults the file didn't have yet.
    if changed || incomplete {
        let saved = AgentPolicy {
            allowed_tiers: allowed_tiers.clone(),
        };
        let untouched: Vec<Tier> = defaulted
            .into_iter()
            .filter(|tier| !allow.contains(tier) && !deny.contains(tier))
            .collect();

        save_policy(&saved)?;
        audit_defaults(&untouched, &saved);
    }

    if !allowed_tiers.contains(&Tier::Containers)
        || !allowed_tiers.contains(&Tier::ContainerControl)
    {
        crate::containers::updates::clear();
    }

    if changed {
        audit::write(AuditEntry::PolicyChanged { allowed_tiers });
    }

    Ok(PolicyChange {
        changed,
        replaced_damaged,
    })
}

pub enum PolicyPairError {
    Pairing(PairError),
    Policy(ConfigUnavailable),
}

pub async fn pair_and_allow(
    invite: PairingInvite,
    insecure: bool,
    allow: &[Tier],
) -> Result<String, PolicyPairError> {
    let checked = check_invite(invite, insecure)
        .await
        .map_err(PolicyPairError::Pairing)?;

    // The code is spent on first use, so confirm the policy can be changed before redeeming it.
    drop(lock_policy().map_err(PolicyPairError::Policy)?);

    let show_repos = || allow.contains(&Tier::Repositories) || may_show_repositories();
    let roots = if show_repos() {
        suggest_discovery_roots()
    } else {
        Vec::new()
    };
    let (config, _) = redeem(checked, crate::machine::read_machine_info().await, |info| {
        if show_repos() {
            roots.clone()
        } else {
            info.hide_repositories();
            Vec::new()
        }
    })
    .await
    .map_err(PolicyPairError::Pairing)?;
    let _lock = lock_policy().map_err(PolicyPairError::Policy)?;

    save_agent_config(&config)
        .map_err(|error| PolicyPairError::Pairing(PairError::ConfigUnavailable(error)))?;
    audit::write(AuditEntry::Paired {
        agent_url: config.agent_url,
        machine_id: config.machine_id.clone(),
    });
    change_locked(allow, &[]).map_err(PolicyPairError::Policy)?;
    Ok(config.machine_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(json: &str) -> ReadPolicy {
        decide(Some(&serde_json::from_str::<PolicyFile>(json).unwrap()))
    }

    #[test]
    fn keeps_denials_from_files_written_before_the_denied_list() {
        let read = read(r#"{"allowedTiers":["git"]}"#);

        assert_eq!(
            read.policy.allowed_tiers,
            vec![Tier::Repositories, Tier::Git, Tier::Update, Tier::Sessions]
        );
        assert_eq!(
            read.defaulted,
            vec![
                Tier::Repositories,
                Tier::Update,
                Tier::Sessions,
                Tier::Containers,
                Tier::ContainerControl,
                Tier::ContainerCleanup,
                Tier::Send,
                Tier::Receive,
                Tier::Management,
                Tier::T3Projects,
                Tier::Skills,
                Tier::LibraryFolders
            ]
        );
        assert!(read.incomplete);
    }

    #[test]
    fn follows_a_complete_file_and_skips_tiers_it_does_not_know() {
        let read = read(
            r#"{"allowedTiers":["git","teleport"],"deniedTiers":["repositories","cleanup","update","sessions","containers","container-control","container-cleanup","send","receive","management","t3-projects","skills","library-folders","teleport"]}"#,
        );

        assert_eq!(read.policy.allowed_tiers, vec![Tier::Git]);
        assert!(read.defaulted.is_empty());
        assert!(!read.incomplete);
    }

    #[test]
    fn gives_undecided_tiers_their_defaults() {
        let read = read(r#"{"allowedTiers":[],"deniedTiers":["git"]}"#);

        assert_eq!(
            read.policy.allowed_tiers,
            vec![
                Tier::Repositories,
                Tier::Cleanup,
                Tier::Update,
                Tier::Sessions
            ]
        );
        assert_eq!(
            read.defaulted,
            vec![
                Tier::Repositories,
                Tier::Cleanup,
                Tier::Update,
                Tier::Sessions,
                Tier::Containers,
                Tier::ContainerControl,
                Tier::ContainerCleanup,
                Tier::Send,
                Tier::Receive,
                Tier::Management,
                Tier::T3Projects,
                Tier::Skills,
                Tier::LibraryFolders
            ]
        );
        assert!(read.incomplete);

        let missing = decide(None);

        assert_eq!(
            missing.policy.allowed_tiers,
            vec![
                Tier::Repositories,
                Tier::Git,
                Tier::Cleanup,
                Tier::Update,
                Tier::Sessions
            ]
        );
        assert!(missing.incomplete);
    }

    #[test]
    fn retires_the_t3_code_tier_without_changing_other_decisions() {
        for file in [
            r#"{"allowedTiers":["git","t3code"],"deniedTiers":["cleanup","update","sessions"]}"#,
            r#"{"allowedTiers":["git"],"deniedTiers":["cleanup","update","sessions","t3code"]}"#,
        ] {
            let read = read(file);
            assert_eq!(
                read.policy.allowed_tiers,
                vec![Tier::Repositories, Tier::Git]
            );
            assert_eq!(
                read.defaulted,
                vec![
                    Tier::Repositories,
                    Tier::Containers,
                    Tier::ContainerControl,
                    Tier::ContainerCleanup,
                    Tier::Send,
                    Tier::Receive,
                    Tier::Management,
                    Tier::T3Projects,
                    Tier::Skills,
                    Tier::LibraryFolders
                ]
            );
            assert!(read.incomplete);
        }
    }

    #[test]
    fn control_does_not_grant_deletion_on_upgrade() {
        let read = read(
            r#"{"allowedTiers":["containers","container-control"],"deniedTiers":["git","cleanup","update","sessions","send","receive"]}"#,
        );
        assert_eq!(
            read.defaulted,
            vec![
                Tier::Repositories,
                Tier::ContainerCleanup,
                Tier::Management,
                Tier::T3Projects,
                Tier::Skills,
                Tier::LibraryFolders
            ]
        );
        assert!(!read.policy.allows(Tier::ContainerCleanup));
    }

    #[test]
    fn inventory_access_does_not_grant_control_on_upgrade() {
        let read = read(
            r#"{"allowedTiers":["containers"],"deniedTiers":["git","cleanup","update","sessions"]}"#,
        );
        assert_eq!(
            read.defaulted,
            vec![
                Tier::Repositories,
                Tier::ContainerControl,
                Tier::ContainerCleanup,
                Tier::Send,
                Tier::Receive,
                Tier::Management,
                Tier::T3Projects,
                Tier::Skills,
                Tier::LibraryFolders
            ]
        );
        assert_eq!(
            read.policy.allowed_tiers,
            vec![Tier::Repositories, Tier::Containers]
        );
        assert!(read.incomplete);
    }
}
