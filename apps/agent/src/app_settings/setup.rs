use std::ffi::{CStr, CString, c_char};
use std::sync::{Mutex, mpsc};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{mpsc as channel, oneshot};
use url::Url;

use super::installation;
use crate::audit::{self, AuditEntry};
use crate::config::{self, AgentConfig, ConfigUnavailable};
use crate::menu_bar::HubState;
use crate::pairing::browser::{ApprovalError, Hub};
use crate::pairing::{self, PairError, PairingInvite};
use crate::protocol::Tier;
use crate::{files, hub, machine, paths, policy, private_folders, service};

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
struct Choices {
    inspect: bool,
    address: String,
    #[serde(skip_serializing)]
    code: Option<String>,
    repositories: bool,
    git: bool,
    cleanup: bool,
    sessions: bool,
    containers: bool,
    control: bool,
    container_cleanup: bool,
    files: bool,
    #[serde(skip_serializing)]
    excluded: Vec<String>,
    #[serde(skip_serializing)]
    changing: Option<String>,
    #[serde(skip_serializing)]
    additions: Vec<String>,
}

impl Choices {
    fn allows_before_exclusions(&self, tier: Tier, update: bool) -> bool {
        match tier {
            Tier::Repositories => self.repositories,
            Tier::Git => self.repositories && self.git,
            Tier::Cleanup => self.repositories && self.cleanup,
            Tier::Sessions => false,
            Tier::Containers => self.containers,
            Tier::ContainerControl => self.containers && self.control,
            Tier::ContainerCleanup => self.containers && self.container_cleanup,
            Tier::Update => update,
            Tier::Management | Tier::Send | Tier::Receive | Tier::T3Projects => false,
        }
    }

    fn remember(&self, unconfirmed: bool, pending: Option<&Pending>) -> Result<(), String> {
        let mut draft = json!(self);
        if self.code.is_some() {
            draft["code"] = json!("");
            draft["address"] = json!("");
        }
        let saved = json!({"draft":draft, "unconfirmed":unconfirmed, "pending":pending});
        files::replace_private(&pending_path(), &serde_json::to_vec(&saved).unwrap())
            .map_err(|_| "Couldn't save setup. Check your settings folder and try again.".into())
    }

    fn save(&self) -> Result<(), String> {
        let _update = installation::editable()?;
        let _lock =
            policy::try_lock_policy().ok_or("FleetFrog is changing settings. Try again.")?;
        ensure_new_install()?;
        let previous = policy::load_policy().map_err(unavailable)?;
        let (allow, deny): (Vec<_>, Vec<_>) = Tier::ALL
            .into_iter()
            .partition(|tier| self.allows_before_exclusions(*tier, previous.allows(Tier::Update)));
        policy::change_locked(&allow, &deny).map_err(unavailable)?;
        let folders = private_folders::load().map_err(folder_problem)?;
        if self.sessions && folders.paths() != self.excluded {
            return Err("The folders to leave out changed. Check them and try again.".into());
        }
        self.remember(false, None)?;
        if self.sessions {
            policy::change_locked(&[Tier::Sessions], &[]).map_err(unavailable)?;
        }
        Ok(())
    }
}

fn folder_problem(error: ConfigUnavailable) -> String {
    format!(
        "Couldn't save the folders to leave out. Session sharing is off. Check {}. {}",
        error.path, error.message
    )
}

fn valid_folder(path: &str) -> bool {
    std::path::Path::new(path).is_absolute()
        && paths::resolve("/", path) == path
        && !path.contains('\0')
}

fn edit_folder(path: &str, leave_out: bool) -> Result<(), String> {
    let _update = installation::editable()?;
    let _lock = policy::try_lock_policy().ok_or("FleetFrog is changing settings. Try again.")?;
    ensure_new_install()?;
    policy::load_policy().map_err(unavailable)?;
    policy::change_locked(&[], &[Tier::Sessions]).map_err(unavailable)?;
    if leave_out {
        if !valid_folder(path) {
            return Err("Choose a folder to leave out. Session sharing is off.".into());
        }
        private_folders::keep_locked(private_folders::named(path)).map_err(folder_problem)?;
    } else {
        private_folders::remove_exclusion_locked(path)?;
    }
    Ok(())
}

fn left_out() -> Option<Vec<String>> {
    private_folders::load().ok().map(|folders| folders.paths())
}

fn unavailable(error: ConfigUnavailable) -> String {
    format!(
        "Check that FleetFrog can read and write {}. {}",
        error.path, error.message
    )
}

#[derive(Serialize, Deserialize)]
struct Pending {
    machine: String,
    unknown_features: bool,
    files: bool,
    repositories: bool,
    sessions: bool,
}

fn pending_path() -> String {
    paths::join(&config::config_directory(), "setup.json")
}

fn saved_setup() -> Value {
    std::fs::read(pending_path())
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn pending(config: &AgentConfig) -> Option<Pending> {
    let saved: Pending = serde_json::from_value(saved_setup().get_mut("pending")?.take()).ok()?;
    (saved.machine == config.machine_id).then_some(saved)
}

pub fn needed() -> bool {
    if installation::legacy() || installation::updating() {
        return true;
    }
    match config::load_agent_config() {
        Ok(None) => !service::is_installed() || installation::missing_cli(),
        Ok(Some(config)) => pending(&config).is_some(),
        Err(_) => false,
    }
}

fn defaults() -> Value {
    if installation::updating() {
        return json!({"step":"updating"});
    }
    if installation::legacy() {
        super::LATEST.lock().unwrap().switching = true;
        return json!({"step":"offerSwitch","address":hub_name(),"version":installation::previous_version()});
    }
    let policy = policy::load_policy();
    let resume = config::load_agent_config().ok().flatten();
    let address = if let Some(config) = &resume {
        Url::parse(&config.agent_url)
            .ok()
            .map(|url| url[url::Position::BeforeHost..url::Position::AfterPort].to_owned())
    } else {
        crate::client::connection::sign_in_status()
            .ok()
            .flatten()
            .and_then(|(url, _)| hub::origin(&url).ok())
    };
    let saved = saved_setup();
    let on = |tier| policy.as_ref().is_ok_and(|p| p.allows(tier));
    json!({"step":"choose", "address":address, "git":on(Tier::Git), "cleanup":on(Tier::Cleanup),
        "resume": resume.is_some(), "leftOut":left_out(), "draft":saved["draft"], "unconfirmed":saved["unconfirmed"]})
}

fn hub_name() -> Option<String> {
    let config = config::load_agent_config().ok()??;
    let url = Url::parse(&config.agent_url).ok()?;
    Some(url[url::Position::BeforeHost..url::Position::AfterPort].to_owned())
}

fn endpoint(choices: &Choices) -> Result<(Url, Option<PairingInvite>), String> {
    if let Some(code) = &choices.code {
        let invite = pairing::decode_pairing_string(code)
            .ok_or("Paste the pairing code from Add machine in FleetFrog.")?;
        return Ok((agent_url(&invite)?, Some(invite)));
    }
    let address = hub::origin(choices.address.trim())
        .map_err(|_| "Enter your hub address, such as https://pond.example.")?;
    Ok((Url::parse(&address).unwrap(), None))
}

fn agent_url(invite: &PairingInvite) -> Result<Url, String> {
    Url::parse(&invite.agent_url)
        .ok()
        .filter(|url| {
            matches!(url.scheme(), "ws" | "wss")
                && url.username().is_empty()
                && url.password().is_none()
        })
        .ok_or_else(|| "Create a new pairing code with a valid agent address.".into())
}

fn plain(url: &Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "ws") || pairing::stays_on_this_computer(url) {
        return None;
    }
    let mut address = url.clone();
    let _ = address.set_scheme("http");
    Some(address.origin().ascii_serialization())
}

fn approval_problem(error: ApprovalError) -> String {
    match error {
        ApprovalError::InvalidAddress | ApprovalError::NotEncrypted => "Check the hub address and try again.",
        ApprovalError::HubTooOld | ApprovalError::NoBrowser => "Use a pairing code to connect to this hub.",
        ApprovalError::HubStarting => "The hub is starting. Try again in a moment.",
        ApprovalError::NotAHub | ApprovalError::Redirected(_) => "Check the hub address. If it opens a sign-in page, use a pairing code.",
        ApprovalError::Unreachable(message) if pairing::suggest_local_network_access(&message) => "Allow FleetFrog in System Settings › Privacy & Security › Local Network, then try again.",
        ApprovalError::Unreachable(message) if message.ends_with("401") || message.ends_with("403") => "Sign in to FleetFrog and create a pairing code.",
        ApprovalError::Unreachable(_) => "Couldn't reach the hub. Check the address and your network, then try again.",
        ApprovalError::Expired => "Approval expired. Open your browser to try again.",
        ApprovalError::Declined => "Approval declined. Open your browser to try again.",
        ApprovalError::Refused => "The hub didn't accept the approval. Try again or use a pairing code.",
    }.into()
}

fn pairing_problem(error: PairError) -> String {
    match error {
        PairError::ConfigUnavailable(error) => unavailable(error),
        PairError::InvalidPairingCode => {
            "This code has expired or been used. Create a new pairing code.".into()
        }
        PairError::HubUnreachable(message) => approval_problem(ApprovalError::Unreachable(message)),
        PairError::CertificateMismatch => {
            "The hub's certificate changed. Check the address and get a new pairing code.".into()
        }
        _ => "Couldn't pair this Mac. Check the hub and try again with a new approval or code."
            .into(),
    }
}

struct Attempt {
    progress: mpsc::Receiver<Value>,
    cancel: Option<oneshot::Sender<()>>,
    confirm: channel::UnboundedSender<String>,
}

static CURRENT: Mutex<Option<Attempt>> = Mutex::new(None);

struct Connection {
    progress: mpsc::Sender<Value>,
    confirmations: channel::UnboundedReceiver<String>,
}

impl Connection {
    async fn confirm(&mut self, address: &str) -> Result<(), String> {
        let _ = self
            .progress
            .send(json!({"step":"http", "address":address}));
        while let Some(confirmed) = self.confirmations.recv().await {
            if confirmed == address {
                return Ok(());
            }
        }
        Err("Setup closed.".into())
    }

    async fn approve(&mut self, choices: &Choices) -> Result<pairing::CheckedInvite, String> {
        let (url, code) = endpoint(choices)?;
        let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
        let permitted = plain(&url);
        if let Some(address) = &permitted {
            self.confirm(address).await?;
        }
        let invite = match code {
            Some(invite) => invite,
            None => {
                let request = Hub::check(url.as_str(), permitted.is_some())
                    .await
                    .map_err(approval_problem)?
                    .request_approval(Some("mac-app"))
                    .await
                    .map_err(approval_problem)?;
                let _ = self
                    .progress
                    .send(json!({"step":"waiting","address":host,"link":request.link().as_str()}));
                request.wait().await.map_err(approval_problem)?
            }
        };
        let agent = agent_url(&invite)?;
        if let Some(address) = plain(&agent)
            && Some(&address) != permitted.as_ref()
        {
            self.confirm(&address).await?;
        }
        let _ = self.progress.send(json!({"step":"pairing","address":host}));
        pairing::check_invite(invite, plain(&agent).is_some())
            .await
            .map_err(pairing_problem)
    }

    async fn run(&mut self, choices: Choices, cancel: oneshot::Receiver<()>) -> Result<(), String> {
        let previous = config::load_agent_config().map_err(unavailable)?;
        let pending = if let Some(config) = &previous
            && choices.changing.is_none()
        {
            pending(config).ok_or("This Mac is already paired. Reopen FleetFrog.")?
        } else {
            config::ensure_config_writable().map_err(unavailable)?;
            if let Some(machine) = &choices.changing {
                if previous.as_ref().map(|config| &config.machine_id) != Some(machine) {
                    return Err("The pairing changed. Reopen FleetFrog.".into());
                }
            } else {
                if installation::missing_cli() {
                    installation::stop_missing_cli().await?;
                }
                choices.save()?;
            }
            let checked = tokio::select! {
                biased;
                _ = cancel => return Ok(()),
                checked = self.approve(&choices) => checked?,
            };
            let Some(paired) = pair(checked, &choices, previous.as_ref()).await? else {
                let _ = self.progress.send(json!({"step":"unconfirmed"}));
                return Ok(());
            };
            paired
        };
        let _ = self.progress.send(
            json!({"step":"starting","files":pending.files,"machine":pending.machine,
            "reposOff":pending.repositories,"sessionsOff":pending.sessions,"unknownFeatures":pending.unknown_features}),
        );
        start(&pending).await
    }
}

fn ensure_new_install() -> Result<(), String> {
    if config::load_agent_config().map_err(unavailable)?.is_some()
        || (service::is_installed() && !installation::missing_cli())
    {
        return Err("This Mac is already set up. Reopen FleetFrog.".into());
    }
    Ok(())
}

async fn pair(
    checked: pairing::CheckedInvite,
    choices: &Choices,
    previous: Option<&AgentConfig>,
) -> Result<Option<Pending>, String> {
    let _update = installation::editable()?;
    let _lock = policy::try_lock_policy().ok_or("FleetFrog is changing settings. Try again.")?;
    if previous.is_some() {
        if !choices.additions.iter().all(|path| valid_folder(path)) {
            return Err("Choose a folder to leave out.".into());
        }
        if config::load_agent_config().map_err(unavailable)?.as_ref() != previous
            || super::needs_registration()
            || installation::legacy()
        {
            return Err("The pairing changed. Reopen FleetFrog.".into());
        }
        policy::load_policy().map_err(unavailable)?;
    } else {
        ensure_new_install()?;
    }
    let excluded = private_folders::load().map_err(unavailable)?.paths();
    if choices
        .excluded
        .iter()
        .any(|folder| !excluded.contains(folder))
    {
        return Err("The folders to leave out changed. Check them and try again.".into());
    }
    choices.remember(previous.is_none(), None)?;
    let roots = if choices.repositories {
        machine::suggest_discovery_roots()
    } else {
        Vec::new()
    };
    let result = pairing::redeem(
        checked,
        machine::machine_info(choices.repositories).await,
        |info| {
            if choices.repositories && (previous.is_some() || policy::may_show_repositories()) {
                roots.clone()
            } else {
                info.hide_repositories();
                Vec::new()
            }
        },
    )
    .await;
    let (config, features) = match result {
        Err(PairError::HubUnreachable(message))
            if !pairing::suggest_local_network_access(&message) =>
        {
            return Ok(None);
        }
        Err(error) => {
            if previous.is_none() {
                choices.remember(false, None)?;
            }
            return Err(pairing_problem(error));
        }
        Ok(reply) => reply,
    };
    if !config::is_uuid(&config.machine_id) || config.token.is_empty() {
        return Err("The hub didn't return a valid pairing. Try again.".into());
    }
    let pending = Pending {
        machine: config.machine_id.clone(),
        files: choices.files,
        unknown_features: features.is_none() && (choices.repositories || choices.sessions),
        repositories: choices.repositories && features.as_ref().is_some_and(|f| !f.repositories),
        sessions: choices.sessions && features.is_some_and(|f| !f.sessions),
    };
    if let Some(old) = previous {
        let current = policy::load_policy().map_err(unavailable)?;
        let same = old.machine_id == config.machine_id && old.agent_url == config.agent_url;
        let (allow, deny): (Vec<_>, Vec<_>) = Tier::ALL.into_iter().partition(|tier| match tier {
            Tier::Sessions => choices.sessions,
            Tier::Send | Tier::Receive => same && choices.files && current.allows(*tier),
            _ => choices.allows_before_exclusions(*tier, current.allows(Tier::Update)),
        });
        let same_id = old.machine_id == config.machine_id;
        if !same_id {
            choices.remember(true, Some(&pending))?;
        }
        installation::stop_current().await?;
        let save = || -> Result<(), String> {
            let mut before_pairing = deny.clone();
            before_pairing.push(Tier::Sessions);
            policy::change_locked(&[], &before_pairing).map_err(unavailable)?;
            for path in &choices.additions {
                private_folders::keep_locked(private_folders::named(path)).map_err(unavailable)?;
            }
            config::save_agent_config(&config).map_err(unavailable)?;
            if same_id {
                choices.remember(true, Some(&pending))?;
            }
            policy::change_locked(&allow, &deny).map_err(unavailable)?;
            Ok(())
        };
        if let Err(problem) = save() {
            if config::load_agent_config().is_ok_and(|current| current.as_ref() == Some(old)) {
                let _ = service::start().await;
            }
            return Err(problem);
        }
    } else {
        choices.remember(true, Some(&pending))?;
        config::save_agent_config(&config).map_err(unavailable)?;
    }
    audit::write(AuditEntry::Paired {
        agent_url: config.agent_url,
        machine_id: config.machine_id,
    });
    Ok(Some(pending))
}

async fn start(pending: &Pending) -> Result<(), String> {
    let _update = installation::editable()?;
    {
        let _lock = policy::lock_policy().map_err(unavailable)?;
        let config = config::load_agent_config().map_err(unavailable)?;
        if config.as_ref().map(|c| &c.machine_id) != Some(&pending.machine) {
            return Err("The pairing changed. Reopen FleetFrog.".into());
        }
        if !std::path::Path::new(&policy::policy_path()).is_file() {
            return Err("Restore your saved permissions and reopen FleetFrog.".into());
        }
        policy::load_policy().map_err(unavailable)?;
        private_folders::load().map_err(unavailable)?;
        if installation::missing_cli() {
            installation::replace_missing_cli().await?;
        } else if !service::is_installed() {
            service::register_app(installation::login_path().await).map_err(|_| "Couldn't save the background service. Check your LaunchAgents folder and try again.")?;
        }
    }
    if super::needs_registration() {
        return Err(
            "Open Settings and choose Register and start to use this copy of FleetFrog.".into(),
        );
    }
    service::start()
        .await
        .map_err(|_| "Couldn't start FleetFrog. Try again or reopen the app.".into())
}

enum Operation {
    Connect(Choices),
    Switch,
    Remove,
}

fn launch(operation: Operation) -> Attempt {
    let (progress, updates) = mpsc::channel();
    let (cancel, cancelled) = oneshot::channel();
    let (confirm, confirmations) = channel::unbounded_channel();
    std::thread::spawn(move || {
        let mut connection = Connection {
            progress,
            confirmations,
        };
        let result = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "Reopen FleetFrog to try again.".to_owned())
            .and_then(|runtime| match operation {
                Operation::Connect(choices) => runtime.block_on(connection.run(choices, cancelled)),
                Operation::Switch => runtime.block_on(installation::switch()),
                Operation::Remove => runtime.block_on(installation::remove()),
            });
        let message = match result {
            Ok(()) => json!({"step":"finished"}),
            Err(problem) => {
                json!({"step":"problem","problem":problem,"leftOut":left_out(),"resume":matches!(config::load_agent_config(),Ok(Some(_))),"repair":super::needs_registration()})
            }
        };
        let _ = connection.progress.send(message);
    });
    Attempt {
        progress: updates,
        cancel: Some(cancel),
        confirm,
    }
}

fn message(input: Option<&str>) -> Value {
    let mut current = CURRENT.lock().unwrap();
    match input {
        Some("defaults") => return defaults(),
        Some("change") => {
            let config = config::load_agent_config().ok().flatten();
            return json!({"step":"change","machine":config.map(|c|c.machine_id),"address":hub_name(),"leftOut":left_out()});
        }
        Some("switch") if current.is_none() => *current = Some(launch(Operation::Switch)),
        Some("remove") if current.is_none() => *current = Some(launch(Operation::Remove)),
        Some("updating") => return json!({"step":"updating","updating":installation::updating()}),
        Some(command) if command.starts_with("leaveOut ") || command.starts_with("include ") => {
            let (action, path) = command.split_once(' ').unwrap();
            let problem = edit_folder(path, action == "leaveOut").err();
            return json!({"step":"choose","leftOut":left_out(),"problem":problem});
        }
        Some("complete") => {
            installation::link_after_connection();
            let _ = std::fs::remove_file(pending_path());
            return Value::Null;
        }
        Some(command) if command.starts_with("confirm ") => {
            if let Some(attempt) = current.as_ref() {
                let _ = attempt.confirm.send(command["confirm ".len()..].into());
            }
        }
        Some("dismiss") => {
            *current = None;
            return Value::Null;
        }
        Some("cancel") => {
            if let Some(attempt) = current.as_mut() {
                attempt.cancel.take();
            }
        }
        Some("live") => {
            let latest = super::LATEST.lock().unwrap();
            let live = super::Live::of(&latest);
            return json!({"step":"live","connected":latest.snapshot.as_ref().is_some_and(|s| matches!(s.hub, HubState::Connected)), "dashboard":live.dashboard,"address":live.hub,"launchAgent":service::launch_agent()});
        }
        Some(text) => match serde_json::from_str::<Choices>(text) {
            Ok(choices) if choices.inspect => {
                return match endpoint(&choices) {
                    Ok((url, _)) => {
                        json!({"step":"review","address":&url[url::Position::BeforeHost..url::Position::AfterPort]})
                    }
                    Err(problem) => json!({"step":"problem","problem":problem}),
                };
            }
            Ok(choices) if current.is_none() => {
                *current = Some(launch(Operation::Connect(choices)))
            }
            _ => return json!({"step":"problem","problem":"Reopen FleetFrog to try again."}),
        },
        None => {}
    }
    let Some(attempt) = current.as_ref() else {
        return Value::Null;
    };
    match attempt.progress.try_recv() {
        Ok(value) => {
            if matches!(
                value["step"].as_str(),
                Some("problem" | "finished" | "unconfirmed")
            ) {
                *current = None;
            }
            value
        }
        Err(mpsc::TryRecvError::Empty) => Value::Null,
        Err(mpsc::TryRecvError::Disconnected) => {
            *current = None;
            json!({"step":"problem","problem":"Reopen FleetFrog to try again."})
        }
    }
}

#[unsafe(no_mangle)]
unsafe extern "C" fn fleetfrog_setup(input: *const c_char) -> *mut c_char {
    let command = (!input.is_null())
        .then(|| unsafe { CStr::from_ptr(input) }.to_str().ok())
        .flatten();
    CString::new(message(command).to_string())
        .unwrap()
        .into_raw()
}

#[cfg(test)]
mod tests;
