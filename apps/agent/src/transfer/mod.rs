pub mod access;
mod folders;
pub mod identity;
mod stream;

use crate::{
    audit::{self, AuditEntry},
    cancel::Cancel,
    config,
    protocol::Tier,
};
use folders::{Entry, Folder, Manifest, Omissions, Plan};
use identity::Identity;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum Request {
    List {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        roots_only: Option<bool>,
        receive: bool,
        folder: String,
    },
    Offer {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        legacy_receiver: Option<bool>,
        id: String,
        peer: String,
        folder: String,
        names: Vec<String>,
        destination: String,
    },
    Check {
        peer: String,
        manifest: Manifest,
    },
    Start {
        id: String,
        replace: bool,
    },
    Poll {
        id: String,
    },
    Cancel {
        id: String,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum Reply {
    Listed {
        roots: Vec<String>,
        folder: String,
        entries: Vec<Entry>,
    },
    Offered {
        manifest: Manifest,
        #[serde(default, skip_serializing_if = "Omissions::is_empty")]
        omitted: Omissions,
    },
    Checked {
        folder: String,
        previous: Vec<Option<u64>>,
    },
    Running {
        bytes: u64,
    },
    Reconnecting {
        bytes: u64,
    },
    Complete,
    Cancelled,
    Failed {
        message: String,
    },
}

struct Job {
    plan: Plan,
    peer: String,
    identity: Identity,
    tier: Tier,
    created: Instant,
}

struct Running {
    id: String,
    folder: String,
    cancel: Cancel,
    state: Mutex<(Instant, Reply)>,
}

impl Running {
    fn update(&self, reply: Reply) {
        *self.state.lock().unwrap() = (Instant::now(), reply);
    }
    fn idle(&self) -> Duration {
        self.state.lock().unwrap().0.elapsed()
    }
    fn status(&self) -> Reply {
        self.state.lock().unwrap().1.clone()
    }
    fn active(&self) -> bool {
        matches!(
            self.status(),
            Reply::Running { .. } | Reply::Reconnecting { .. }
        )
    }
}

#[derive(Default)]
struct Transfers {
    pending: HashMap<String, Job>,
    worker: Option<std::thread::JoinHandle<()>>,
    stopping: bool,
    recent: Vec<Arc<Running>>,
}
static TRANSFERS: LazyLock<Mutex<Transfers>> = LazyLock::new(Mutex::default);
const EXPIRED: &str = "This transfer expired. Review the files again.";
const BUSY: &str = "A transfer is running on this machine. Wait for it to finish.";

fn remember(job: Job) -> Result<(), String> {
    if !config::is_uuid(&job.peer)
        || job.peer == job.identity.machine
        || !config::is_uuid(&job.plan.manifest.id)
    {
        return Err(EXPIRED.into());
    }
    let mut transfers = TRANSFERS.lock().unwrap();
    transfers
        .pending
        .retain(|_, j| j.created.elapsed() < Duration::from_secs(600));
    let id = job.plan.manifest.id.clone();
    if transfers.pending.contains_key(&id) || transfers.recent.iter().any(|r| r.id == id) {
        return Err(EXPIRED.into());
    }
    if transfers.pending.len() >= 8 {
        let oldest = transfers
            .pending
            .iter()
            .min_by_key(|(_, v)| v.created)
            .map(|(id, _)| id.clone());
        if let Some(id) = oldest {
            transfers.pending.remove(&id);
        }
    }
    transfers.pending.insert(id, job);
    Ok(())
}

pub use folders::recover;

pub fn uses(folder: &std::path::Path) -> bool {
    let folder = std::fs::canonicalize(folder);
    let transfers = TRANSFERS.lock().unwrap();
    transfers.recent.iter().any(|run| {
        run.active()
            && match (&folder, std::fs::canonicalize(&run.folder)) {
                (Ok(folder), Ok(transferred)) => {
                    transferred.starts_with(folder) || folder.starts_with(&transferred)
                }
                _ => true,
            }
    })
}

#[cfg(test)]
pub fn running_between_files(folder: &str) -> impl FnOnce() + use<> {
    let run = Arc::new(Running {
        id: folder.to_owned(),
        folder: folder.to_owned(),
        cancel: Cancel::new(),
        state: Mutex::new((Instant::now(), Reply::Running { bytes: 1 })),
    });
    TRANSFERS.lock().unwrap().recent.push(run.clone());
    move || run.update(Reply::Complete)
}

pub fn shutdown() {
    let mut transfers = TRANSFERS.lock().unwrap();
    transfers.stopping = true;
    for run in &transfers.recent {
        run.cancel.cancel();
    }
    let worker = transfers.worker.take();
    drop(transfers);
    if let Some(worker) = worker {
        let _ = worker.join();
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn try_lock() -> Result<Option<std::fs::File>, String> {
    use std::os::unix::fs::OpenOptionsExt;
    let file = std::fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .open(std::path::Path::new(&config::config_directory()).join("transfer.lock"))
        .map_err(|error| error.to_string())?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn start(id: String, replace: bool) -> Result<Reply, String> {
    let config = config::load_agent_config()
        .map_err(|_| EXPIRED)?
        .ok_or(EXPIRED)?;
    let mut transfers = TRANSFERS.lock().unwrap();
    if transfers.stopping || transfers.recent.iter().any(|r| r.active()) {
        return Err(BUSY.into());
    }
    #[cfg(target_os = "macos")]
    let transfer = try_lock()?.ok_or(BUSY)?;
    let job = transfers.pending.remove(&id).ok_or(EXPIRED)?;
    if job.identity.machine != config.machine_id {
        return Err(
            "This machine was paired again. Run fleetfrog agent files --join to link it again."
                .into(),
        );
    }
    if job.created.elapsed() >= Duration::from_secs(600) {
        return Err(EXPIRED.into());
    }
    if job.tier == Tier::Receive && !replace && job.plan.previous().iter().any(Option::is_some) {
        return Err("Review the files to replace first.".into());
    }
    let run = Arc::new(Running {
        id: id.clone(),
        folder: job.plan.path(),
        cancel: Cancel::new(),
        state: Mutex::new((Instant::now(), Reply::Running { bytes: 0 })),
    });
    let worker = run.clone();
    let handle = std::thread::Builder::new()
        .name("file-transfer".into())
        .spawn(move || {
            #[cfg(target_os = "macos")]
            let _transfer = transfer;
            let plan = &job.plan;
            audit::write(AuditEntry::FileTransfer {
                id,
                peer: job.peer.clone(),
                direction: job.tier,
                folder: plan.path(),
                names: plan
                    .manifest
                    .files
                    .iter()
                    .take(8)
                    .map(|f| f.path.clone())
                    .collect(),
                files: plan.manifest.files.len(),
                replacements: if job.tier == Tier::Receive {
                    plan.previous().iter().flatten().count()
                } else {
                    0
                },
                bytes: plan.manifest.files.iter().map(|f| f.size).sum(),
            });
            worker.update(crate::runtime().block_on(stream::execute(job, config, &worker)));
        })
        .map_err(|e| e.to_string())?;
    transfers.worker = Some(handle);
    if transfers.recent.len() >= 16 {
        transfers.recent.remove(0);
    }
    transfers.recent.push(run);
    Ok(Reply::Running { bytes: 0 })
}

fn handle(request: Request) -> Result<Reply, String> {
    match request {
        Request::List {
            receive,
            folder,
            roots_only,
        } => {
            let tier = if receive { Tier::Receive } else { Tier::Send };
            let settings = access::allowed(tier)?;
            let roots = settings
                .roots(tier)
                .iter()
                .map(|r| r.path.clone())
                .collect();
            if roots_only == Some(true) {
                return Ok(Reply::Listed {
                    roots,
                    folder: settings.folder(tier, ".")?.0.path,
                    entries: vec![],
                });
            }
            let folder = Folder::new(&settings, tier, &folder)?;
            Ok(Reply::Listed {
                roots,
                folder: folder.path(),
                entries: folder.list()?,
            })
        }
        Request::Offer {
            legacy_receiver,
            id,
            peer,
            folder,
            names,
            destination,
        } => {
            let tier = Tier::Send;
            let settings = access::allowed(tier)?;
            let folder = Folder::new(&settings, tier, &folder)?;
            let plan = Plan::offer(
                folder,
                id,
                names,
                destination,
                legacy_receiver.unwrap_or_default(),
            )?;
            let manifest = plan.manifest.clone();
            let omitted = plan.omitted.clone();
            remember(Job {
                plan,
                peer,
                identity: settings.identity,
                tier,
                created: Instant::now(),
            })?;
            Ok(Reply::Offered { manifest, omitted })
        }
        Request::Check { peer, manifest } => {
            let tier = Tier::Receive;
            let settings = access::allowed(tier)?;
            let folder = Folder::new(&settings, tier, &manifest.destination)?;
            let plan = Plan::check(folder, manifest)?;
            let reply = Reply::Checked {
                folder: plan.path(),
                previous: plan.previous(),
            };
            remember(Job {
                plan,
                peer,
                identity: settings.identity,
                tier,
                created: Instant::now(),
            })?;
            Ok(reply)
        }
        Request::Start { id, replace } => start(id, replace),
        Request::Poll { ref id } | Request::Cancel { ref id } => {
            let mut transfers = TRANSFERS.lock().unwrap();
            if matches!(request, Request::Cancel { .. }) && transfers.pending.remove(id).is_some() {
                return Ok(Reply::Cancelled);
            }
            let run = transfers
                .recent
                .iter()
                .find(|r| r.id == *id)
                .ok_or(EXPIRED)?;
            if matches!(request, Request::Cancel { .. }) && run.active() {
                run.cancel.cancel();
            }
            Ok(run.status())
        }
    }
}

pub async fn answer(request: Request) -> Reply {
    static INSPECT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    if matches!(request, Request::Poll { .. } | Request::Cancel { .. }) {
        return handle(request).unwrap_or_else(|message| Reply::Failed { message });
    }
    let Ok(permit) = INSPECT.try_acquire() else {
        return Reply::Failed {
            message: BUSY.into(),
        };
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _permit = permit;
        let _ = tx.send(handle(request));
    });
    rx.await
        .unwrap_or_else(|_| Err(EXPIRED.into()))
        .unwrap_or_else(|message| Reply::Failed { message })
}
