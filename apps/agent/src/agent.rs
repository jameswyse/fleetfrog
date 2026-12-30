//! Staying connected to the hub: one session per connection, following the hub's commands, with
//! reconnection and backoff between sessions.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;
#[cfg(test)]
use serde_json::json;
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::actions::archive::Folders;
use crate::actions::runner::{ActionRunner, PendingReports};
use crate::coding_agents::{self, AnsweredVersions};
use crate::config::{
    AgentConfig, ConfigUnavailable, bind_pairing, check_pairing, load_agent_config, load_policy,
    policy_path, record_policy_defaults,
};
use crate::disk_use::{self, MeasuredFolders};
use crate::folders::create_repository_folder;
use crate::history::{Collector, Progress};
use crate::hub::rpc::{HubClient, RpcError, StreamItem};
use crate::limits::{self, FailingHomes};
use crate::live_usage;
use crate::log;
use crate::machine::{UsageReader, read_machine_info};
use crate::menu_bar::MenuBar;
use crate::process::Cancel;
use crate::protocol::{
    ActionUpdate, AgentCapabilities, AgentRequest, AgentSchedule, Configuration, FolderOutcome,
    GithubCli, HistoryTool, HubCommand, Tier, failed,
};
use crate::scanner::Scanner;
use crate::silent_drives::{NOT_ANSWERING, Silent, ask, until_answering};
use crate::store::default_trash_directory;
use crate::t3_code;
use crate::tailscale::NodeReader;
use crate::update;

/// Sent every `heartbeatSeconds`. The hub ends a connection that goes quiet.
const HEARTBEAT: Duration = Duration::from_secs(15);
const FIRST_RETRY_DELAY: Duration = Duration::from_secs(1);
const MAXIMUM_RETRY_DELAY: Duration = Duration::from_secs(15);
/// Disk space and load change slowly, and a minute keeps the dashboard current enough.
const USAGE_INTERVAL: Duration = Duration::from_secs(60);
const SHORTEST_WAIT_FOR_SILENT_FOLDERS: Duration = Duration::from_secs(5 * 60);
/// How long an ending session waits for an inspection to finish once its fetch has stopped.
const INSPECTION_STOP: Duration = Duration::from_secs(5);
/// A connection that lasted this long was healthy, so the next retry starts from the shortest delay.
const HEALTHY_CONNECTION: Duration = Duration::from_secs(60);

pub enum AgentStopped {
    NotPaired,
    /// The hub no longer accepts this machine's token, usually because it was removed.
    MachineRemoved,
    ConfigUnavailable(ConfigUnavailable),
    /// The owner stopped the agent, such as with Ctrl-C or the service manager.
    Stopped,
    PairingChanged,
    Updated {
        executable: PathBuf,
    },
}

fn read_capabilities(menu_bar: &MenuBar) -> AgentCapabilities {
    let policy = crate::management::snapshot();

    AgentCapabilities {
        settings: policy.as_ref().ok().and_then(|(_, status)| status.clone()),
        history_tools: HistoryTool::ALL.to_vec(),
        policy_readable: policy.is_ok(),
        allowed_tiers: policy
            .map(|(policy, _)| policy.allowed_tiers)
            .unwrap_or_default(),
        updates_itself: update::UPDATES_ITSELF,
        refreshes_limits: true,
        reports_live_usage: true,
        reports_containers: true,
        controls_containers: true,
        cleans_containers: true,
        reads_container_logs: true,
        checks_container_updates: true,
        updates_services: true,
        paces_git_status: true,
        measures_disk_use: true,
        checks_git_state: true,
        checks_discard: true,
        fast_forwards_branches: true,
        checks_cleanup: true,
        clears_rebuildable: true,
        sends_project_files: true,
        shared_archive: std::fs::read_dir(crate::paths::home()).is_ok_and(|entries| {
            entries
                .flatten()
                .any(|entry| entry.file_name() == "FleetFrog Archive")
        }),
        menu_bar_visible: menu_bar.visible(),
    }
}

/// Says once, rather than every heartbeat, that the policy can't be read.
fn warn_if_unreadable(capabilities: &AgentCapabilities) {
    if !capabilities.policy_readable {
        log::warning_only(&format!(
            "The policy at {} can't be read, so no actions are allowed",
            policy_path()
        ));
    }
}

enum SessionEnd {
    Closed,
    Disconnected(String),
    MachineRemoved,
    Updated(PathBuf),
}

#[derive(Debug, PartialEq, Eq)]
struct Unreadable {
    tag: String,
    /// The run the hub is waiting on, when the command carries one.
    run_id: Option<String>,
}

fn read_command(received: Value) -> Result<HubCommand, Unreadable> {
    let unreadable = |received: &Value| Unreadable {
        tag: received
            .get("_tag")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string(),
        run_id: received
            .get("runId")
            .and_then(Value::as_str)
            .map(String::from),
    };

    match serde_json::from_value::<HubCommand>(received.clone()) {
        Ok(HubCommand::RunAction { request, .. }) if !request.is_valid() => {
            Err(unreadable(&received))
        }
        Ok(command) => Ok(command),
        Err(_) => Err(unreadable(&received)),
    }
}

/// The session's timers, which restart whenever the configuration changes.
struct Schedule {
    configuration: Option<Configuration>,
    configured_at: Option<Instant>,
    last_discovery: Option<Instant>,
    timers: Option<JoinHandle<()>>,
}

struct Session {
    client: Arc<HubClient>,
    advertised: tokio::sync::Mutex<AgentCapabilities>,
    scanner: Arc<Scanner>,
    runner: ActionRunner,
    folders: Arc<Mutex<Folders>>,
    home: String,
    schedule: Arc<Mutex<Schedule>>,
    /// Scans, which run in the session rather than under a timer, so restarting the timers never
    /// cuts one short.
    tasks: Mutex<Vec<tokio::task::AbortHandle>>,
    /// Inspections, which the runner stops when the session ends, so any fetch stops cleanly.
    inspections: Mutex<Vec<JoinHandle<()>>>,
    disk_use: Mutex<Cancel>,
    collected_tools: watch::Sender<Vec<HistoryTool>>,
    dashboard_visible: watch::Sender<bool>,
    limit_tools: watch::Sender<Vec<HistoryTool>>,
    limits_refresh: Arc<Notify>,
    live_usage_seconds: watch::Sender<Option<u64>>,
    watching_containers: watch::Sender<Option<bool>>,
    check_updates: Arc<Notify>,
    refresh_containers: mpsc::Sender<crate::containers::Refresh>,
    container_changes: Mutex<Vec<JoinHandle<()>>>,
    log_reads: Mutex<std::collections::HashMap<String, tokio::task::AbortHandle>>,
    reads_t3_threads: watch::Sender<bool>,
    saves_session_titles: watch::Sender<bool>,
    records_coding_agents: watch::Sender<bool>,
    program_readers: Mutex<Vec<JoinHandle<()>>>,
    program_readers_stop: crate::process::Cancel,
    recovery: Arc<update::Recovery>,
    menu_bar: MenuBar,
    restart: watch::Sender<Option<PathBuf>>,
}

impl Session {
    async fn advertise(&self) {
        let mut advertised = self.advertised.lock().await;
        let current = read_capabilities(&self.menu_bar);
        if current == *advertised || (current.policy_readable && current.settings.is_none()) {
            return;
        }

        warn_if_unreadable(&current);
        match self
            .client
            .call(AgentRequest::Advertise {
                capabilities: current.clone(),
            })
            .await
        {
            Ok(_) => *advertised = current,
            Err(error) => log::warning("Could not tell the hub what this machine allows", error),
        }
    }

    /// Keeps a task the session started, so ending the session stops it.
    fn track<T>(&self, task: JoinHandle<T>) -> JoinHandle<T> {
        let mut tasks = self.tasks.lock().unwrap();

        tasks.retain(|task| !task.is_finished());
        tasks.push(task.abort_handle());
        task
    }

    /// Restarts the timers, keeping discovery on its cadence from its last pass.
    fn reschedule(self: &Arc<Self>, discover_now: bool) {
        let mut schedule = self.schedule.lock().unwrap();
        let Some(current) = schedule.configuration.clone() else {
            return;
        };
        let now = Instant::now();
        let remaining = |seconds: u64, since: Option<Instant>| match since {
            None => Duration::ZERO,
            Some(since) => Duration::from_secs(seconds).saturating_sub(now - since),
        };
        let until_discovery = if discover_now {
            Duration::ZERO
        } else {
            remaining(current.schedule.discovery_seconds, schedule.last_discovery)
        };

        if let Some(timers) = schedule.timers.take() {
            timers.abort();
        }

        let session = self.clone();

        schedule.timers = Some(tokio::spawn(async move {
            let discovery = {
                let session = session.clone();
                let current = current.clone();

                async move {
                    tokio::time::sleep(until_discovery).await;

                    let interval = Duration::from_secs(current.schedule.discovery_seconds);

                    loop {
                        let pass = session.clone();
                        let configuration = current.clone();
                        let silent = session
                            .track(tokio::spawn(
                                async move { pass.discover(&configuration).await },
                            ))
                            .await
                            .unwrap_or_default();
                        let next = tokio::time::sleep(interval);

                        if silent.is_empty() {
                            next.await;
                            continue;
                        }

                        let answering = async {
                            tokio::time::sleep(SHORTEST_WAIT_FOR_SILENT_FOLDERS).await;
                            until_answering(&silent).await;
                        };

                        tokio::select! {
                            () = next => {}
                            () = answering => {}
                        }
                    }
                }
            };
            let github = {
                let session = session.clone();
                let schedule = current.schedule;

                async move { session.scanner.keep_github_current(&schedule).await }
            };
            let status = async move {
                session.scanner.discovered().await;

                loop {
                    let pass = session.clone();
                    let configuration = current.clone();
                    let pause = session
                        .track(tokio::spawn(
                            async move { pass.status(&configuration).await },
                        ))
                        .await
                        .unwrap_or(Duration::from_secs(current.schedule.status_seconds));

                    tokio::time::sleep(pause).await;
                }
            };

            tokio::join!(discovery, github, status);
        }));
    }

    async fn discover(&self, current: &Configuration) -> Vec<String> {
        let result = self
            .scanner
            .discover(
                &current.discovery_roots,
                current.archive_folder.as_deref(),
                Duration::from_secs(current.schedule.github_seconds),
            )
            .await;

        match result {
            Ok(silent) => {
                if silent.is_empty() {
                    self.schedule.lock().unwrap().last_discovery = Some(Instant::now());
                }

                silent
            }
            Err(error) => {
                log::warning("Discovery failed", error);
                Vec::new()
            }
        }
    }

    async fn status(&self, current: &Configuration) -> Duration {
        if let Err(error) = self.scanner.status(&current.schedule).await {
            log::warning("Status scan failed", error);
            return Duration::from_secs(current.schedule.status_seconds);
        }

        if let Some(retry) = self.scanner.retry_archives() {
            self.track(tokio::spawn(async move {
                if let Err(error) = retry.await {
                    log::warning("Archive status scan failed", error);
                }
            }));
        }
        self.scanner.until_next_pass(&current.schedule)
    }

    fn change_containers(
        self: &Arc<Self>,
        request_id: String,
        operation: crate::containers::control::Operation,
    ) {
        let session = self.clone();
        let preparing = operation.preparing();
        let task = tokio::spawn(async move {
            let cleanup = matches!(operation, crate::containers::control::Operation::Cleanup(_));
            let result = crate::containers::control::run(operation).await;
            if cleanup {
                let _ = session
                    .refresh_containers
                    .try_send(crate::containers::Refresh::AfterCleanup);
            } else {
                let (done, reported) = oneshot::channel();
                if session
                    .refresh_containers
                    .try_send(crate::containers::Refresh::Now(done))
                    .is_ok()
                {
                    let _ = tokio::time::timeout(Duration::from_secs(4), reported).await;
                }
            }
            if let Err(error) = session
                .client
                .call(AgentRequest::ReportContainerControl { request_id, result })
                .await
            {
                log::warning("Could not report container control", error);
            }
        });
        if preparing {
            self.track(task);
        } else {
            let mut tasks = self.container_changes.lock().unwrap();
            tasks.retain(|task| !task.is_finished());
            tasks.push(task);
        }
    }

    async fn handle(self: &Arc<Self>, received: Value) {
        let command = match read_command(received) {
            Ok(command) => command,
            Err(unreadable) => {
                log::warning_only(&format!(
                    "Skipped a command this agent can't read: {}",
                    unreadable.tag
                ));

                // A run the hub is waiting on ends as failed, rather than staying queued forever.
                if let Some(run_id) = unreadable.run_id {
                    let update = ActionUpdate::Finished {
                        outcome: failed(
                            "The action request is invalid. Refresh the dashboard and try again.",
                        ),
                        output: Vec::new(),
                    };
                    let runner = self.runner.clone();
                    self.track(tokio::spawn(async move {
                        runner.send(&run_id, update).await;
                    }));
                }

                return;
            }
        };

        match command {
            HubCommand::Configure(next) => {
                self.client.compress_up_to(next.decompressed_message_limit);
                self.reads_t3_threads.send_replace(next.reads_t3_threads);
                self.saves_session_titles
                    .send_replace(next.saves_session_titles);
                self.records_coding_agents
                    .send_replace(next.records_coding_agents);
                self.watching_containers.send_if_modified(|watching| {
                    std::mem::replace(watching, next.watching_containers)
                        != next.watching_containers
                });
                self.live_usage_seconds.send_if_modified(|seconds| {
                    std::mem::replace(seconds, next.schedule.live_usage_seconds)
                        != next.schedule.live_usage_seconds
                });
                self.dashboard_visible.send_if_modified(|visible| {
                    std::mem::replace(visible, next.schedule.dashboard_visible)
                        != next.schedule.dashboard_visible
                });

                // Each of these changes where checkouts are found or what's reported about them, so
                // discovery runs again at once.
                let (discovery_changed, timers_changed) = {
                    let mut schedule = self.schedule.lock().unwrap();
                    let timers_changed = schedule.configuration.as_ref().is_none_or(|current| {
                        AgentSchedule {
                            live_usage_seconds: next.schedule.live_usage_seconds,
                            ..current.schedule
                        } != next.schedule
                    });
                    let changed = schedule.configuration.as_ref().is_none_or(|current| {
                        current.discovery_roots != next.discovery_roots
                            || current.archive_folder != next.archive_folder
                    });
                    let collection_changed = schedule
                        .configuration
                        .as_ref()
                        .is_none_or(|current| current.collect_sessions != next.collect_sessions);

                    if collection_changed {
                        self.collected_tools
                            .send_replace(next.collect_sessions.clone());
                        self.menu_bar.forget_readings();
                        self.limit_tools.send_replace(next.tools_with_limits());
                    }

                    *self.folders.lock().unwrap() = Folders {
                        roots: next.discovery_roots.clone(),
                        archive_folder: next.archive_folder.clone(),
                    };
                    schedule.configured_at.get_or_insert_with(Instant::now);
                    schedule.configuration = Some(next);
                    (changed, changed || timers_changed)
                };

                if timers_changed {
                    self.reschedule(discovery_changed);
                }
            }
            HubCommand::Refresh {} => self.reschedule(true),
            HubCommand::RefreshLimits {} => self.limits_refresh.notify_one(),
            HubCommand::RunAction {
                run_id,
                request,
                guard,
            } => self.runner.run(run_id, request, guard, None),
            HubCommand::RunCleanup {
                run_id,
                request,
                target,
            } => self.runner.run(run_id, request, None, Some(target)),
            HubCommand::CancelAction { run_id } => self.runner.cancel(&run_id),
            HubCommand::CheckContainerUpdates {} => self.check_updates.notify_one(),
            HubCommand::ReadContainerLogs { request_id, window } => {
                let mut reads = self.log_reads.lock().unwrap();
                reads.retain(|_, task| !task.is_finished());
                let client = self.client.clone();
                let id = request_id.clone();
                let task = self.track(tokio::spawn(async move {
                    let page = crate::containers::logs::read(window).await;
                    let _ = client
                        .call(AgentRequest::ReportContainerLogs { request_id, page })
                        .await;
                }));
                if let Some(old) = reads.insert(id, task.abort_handle()) {
                    old.abort()
                }
            }
            HubCommand::CancelContainerLogs { request_id } => {
                if let Some(task) = self.log_reads.lock().unwrap().remove(&request_id) {
                    task.abort()
                }
            }
            HubCommand::UpdateService {
                request_id,
                request,
            } => self.change_containers(
                request_id,
                crate::containers::control::Operation::Service(request),
            ),
            HubCommand::ControlContainers { request_id, change } => self.change_containers(
                request_id,
                crate::containers::control::Operation::Control(change),
            ),
            HubCommand::CleanContainers { request_id, items } => self.change_containers(
                request_id,
                crate::containers::control::Operation::Cleanup(items),
            ),
            HubCommand::AgentSettings {
                request_id,
                revision,
                actor,
                operation,
            } => {
                let client = self.client.clone();
                let session = self.clone();
                self.track(tokio::spawn(async move {
                    let result = tokio::task::spawn_blocking(move || {
                        crate::management::apply(&revision, actor, operation)
                    })
                    .await;
                    let (folders, problem) = match result {
                        Ok(Ok(folders)) => (folders, None),
                        Ok(Err(problem)) => (None, Some(problem)),
                        Err(_) => (None, Some("Check the settings on the machine.".into())),
                    };
                    if folders.is_none() {
                        session.advertise().await;
                    }
                    if let Err(error) = client
                        .call(AgentRequest::ReportAgentSettings {
                            request_id,
                            problem,
                            folders,
                        })
                        .await
                    {
                        log::warning("Could not report agent settings", error);
                    }
                }));
            }
            HubCommand::Transfer {
                request_id,
                request,
            } => {
                let client = self.client.clone();
                self.track(tokio::spawn(async move {
                    let reply = crate::transfer::answer(request).await;
                    if let Err(error) = client
                        .call(AgentRequest::ReportTransfer { request_id, reply })
                        .await
                    {
                        log::warning("Could not report a transfer", error);
                    }
                }));
            }
            HubCommand::CreateFolder { request_id, path } => {
                let folders = self.folders.lock().unwrap().clone();
                let home = self.home.clone();
                let outcome =
                    if !crate::checkout_disks::destinations_available(&[path.as_str()]).await {
                        FolderOutcome::Failed {
                            message: NOT_ANSWERING.into(),
                        }
                    } else {
                        ask(&path.clone(), move || {
                            create_repository_folder(
                                &path,
                                &folders.roots,
                                folders.archive_folder.as_deref(),
                                &home,
                            )
                        })
                        .await
                        .unwrap_or_else(|Silent| FolderOutcome::Failed {
                            message: NOT_ANSWERING.into(),
                        })
                    };
                let answered = self
                    .client
                    .call(AgentRequest::ReportFolder {
                        request_id,
                        outcome: outcome.clone(),
                    })
                    .await;

                match answered {
                    Err(error) => log::warning("Could not answer a folder request", error),
                    // Rediscovers so the hub sees the folder, including one that was there all along.
                    Ok(_) if !matches!(outcome, FolderOutcome::Failed { .. }) => {
                        self.reschedule(true)
                    }
                    Ok(_) => {}
                }
            }
            // An inspection fetches and measures, so it runs beside the commands that follow it.
            HubCommand::Inspect {
                request_id,
                path,
                worktree,
                local_only,
                shared_archive,
            } => {
                let session = self.clone();

                let mut inspections = self.inspections.lock().unwrap();

                inspections.retain(|inspection| !inspection.is_finished());
                inspections.push(tokio::spawn(async move {
                    let result = session
                        .runner
                        .inspect(
                            &path,
                            worktree.as_deref(),
                            local_only.unwrap_or(false),
                            shared_archive.unwrap_or(false),
                        )
                        .await;

                    if let Err(error) = session
                        .client
                        .call(AgentRequest::ReportInspection { request_id, result })
                        .await
                    {
                        log::warning("Could not answer an inspection", error);
                    }
                }));
            }
            HubCommand::MeasureDiskUse {
                request_id,
                repositories_only,
            } => self.measure_disk_use(request_id, repositories_only.unwrap_or(false)),
            HubCommand::StopMeasuringDiskUse {} => self.disk_use.lock().unwrap().cancel(),
            HubCommand::Update { version } => self.update(version),
            HubCommand::SetMenuBar { visible } => self.menu_bar.set_visible(visible),
        }
    }

    fn measure_disk_use(self: &Arc<Self>, request_id: String, repositories_only: bool) {
        let session = self.clone();
        let stop = Cancel::new();

        std::mem::replace(&mut *self.disk_use.lock().unwrap(), stop.clone()).cancel();
        self.track(tokio::spawn(async move {
            let measure = async {
                let _shown = session.menu_bar.show_measuring();

                session.scanner.discovered().await;

                let folders = session.folders.lock().unwrap().clone();
                let may_read_sessions = !repositories_only
                    && load_policy().is_ok_and(|policy| policy.allows(Tier::Sessions));

                disk_use::measure(
                    MeasuredFolders {
                        checkouts: session.scanner.locations(),
                        archive: folders.resolve().await.archive,
                        trash: default_trash_directory(),
                        home: session.home.clone(),
                        sessions: may_read_sessions
                            .then(disk_use::session_places)
                            .unwrap_or_default(),
                    },
                    &stop,
                    repositories_only,
                )
                .await
            };
            let measured = stop.unless_cancelled(measure).await.flatten();
            let Some(result) = measured else {
                return;
            };

            if let Err(error) = session
                .client
                .call(AgentRequest::ReportDiskUse { request_id, result })
                .await
            {
                log::warning("Could not report what fills the disk", error);
            }
        }));
    }

    fn update(self: &Arc<Self>, version: String) {
        let session = self.clone();

        log::info(&format!("Updating the agent to {version}"));
        self.track(tokio::spawn(async move {
            let _shown = session.menu_bar.show_update(&version);
            let installed = if load_policy().is_ok_and(|policy| policy.allows(Tier::Update)) {
                update::install(&version, update::Source::Agent(session.recovery.installed.clone())).await
            } else {
                Err(
                    "This machine's owner hasn't allowed updates from the hub. Run fleetfrog agent allow update on it, or fleetfrog update there."
                        .to_string(),
                )
            };

            match installed {
                Ok(executable) => {
                    log::info(&format!("Prepared the agent update to {version}"));
                    session.restart.send_replace(Some(executable));
                }
                Err(message) => {
                    log::warning(
                        &format!("Could not update the agent to {version}"),
                        &message,
                    );

                    if let Err(error) = session
                        .client
                        .call(AgentRequest::ReportUpdateFailure { version, message, rolled_back: None })
                        .await
                    {
                        log::warning("Could not report the failed update", error);
                    }
                }
            }
        }));
    }

    async fn shut_down(&self) {
        self.client.stop_retries.cancel();
        if let Some(timers) = self.schedule.lock().unwrap().timers.take() {
            timers.abort();
        }

        self.disk_use.lock().unwrap().cancel();

        // Scans only read, so they stop at once.
        for task in std::mem::take(&mut *self.tasks.lock().unwrap()) {
            task.abort();
        }

        self.program_readers_stop.cancel();

        let program_readers = std::mem::take(&mut *self.program_readers.lock().unwrap());

        for reader in program_readers {
            let _ = reader.await;
        }

        // Stopping the runner stops the actions that can stop, and any fetch an inspection is
        // running, then waits for the rest.
        self.runner.shut_down().await;
        let changes = std::mem::take(&mut *self.container_changes.lock().unwrap());
        for task in changes {
            let _ = task.await;
        }

        let inspections = std::mem::take(&mut *self.inspections.lock().unwrap());

        for inspection in inspections {
            let stopping = inspection.abort_handle();

            if tokio::time::timeout(INSPECTION_STOP, inspection)
                .await
                .is_err()
            {
                stopping.abort();
            }
        }

        self.client.close().await;
    }
}

struct Pending {
    reports: PendingReports,
    recovery: Arc<update::Recovery>,
    menu_bar: MenuBar,
}

/// One connection to the hub: follows its commands until the connection ends.
async fn run_session(
    config: &AgentConfig,
    stopping: &Cancel,
    pending: &Pending,
    usage_reader: &UsageReader,
    failing_limits: &FailingHomes,
    agent_versions: &AnsweredVersions,
    collected: &Arc<tokio::sync::Mutex<Progress>>,
) -> SessionEnd {
    let client = match stopping.unless_cancelled(HubClient::connect(config)).await {
        None => return SessionEnd::Closed,
        Some(Ok(client)) => Arc::new(client),
        Some(Err(error)) => return SessionEnd::Disconnected(error),
    };

    log::info("Connected to hub");
    if stopping
        .unless_cancelled(pending.reports.replay(&client))
        .await
        .is_none()
    {
        client.close().await;
        return SessionEnd::Closed;
    }

    let Some(info) = stopping.unless_cancelled(read_machine_info()).await else {
        client.close().await;
        return SessionEnd::Closed;
    };
    let folders = Arc::new(Mutex::new(Folders::default()));
    let login = match &info.github_cli {
        GithubCli::Available { login } => Some(login.clone()),
        GithubCli::Unavailable { .. } => None,
    };
    let scanner = Arc::new(Scanner::new(
        client.clone(),
        login,
        default_trash_directory(),
        folders.clone(),
    ));
    let runner = ActionRunner::new(
        scanner.clone(),
        client.clone(),
        folders.clone(),
        default_trash_directory(),
        pending.reports.clone(),
        pending.menu_bar.clone(),
    );
    let (refresh_containers, refreshes) = mpsc::channel(1);
    let capabilities = read_capabilities(&pending.menu_bar);
    warn_if_unreadable(&capabilities);
    let session = Arc::new(Session {
        advertised: tokio::sync::Mutex::new(capabilities.clone()),
        client: client.clone(),
        scanner,
        runner,
        folders,
        home: info.home_directory.clone(),
        schedule: Arc::new(Mutex::new(Schedule {
            configuration: None,
            configured_at: None,
            last_discovery: None,
            timers: None,
        })),
        tasks: Mutex::new(Vec::new()),
        inspections: Mutex::new(Vec::new()),
        disk_use: Mutex::new(Cancel::new()),
        collected_tools: watch::channel(Vec::new()).0,
        dashboard_visible: watch::channel(false).0,
        limit_tools: watch::channel(Vec::new()).0,
        limits_refresh: Arc::default(),
        live_usage_seconds: watch::channel(None).0,
        watching_containers: watch::channel(None).0,
        check_updates: Arc::default(),
        refresh_containers,
        container_changes: Mutex::default(),
        log_reads: Mutex::default(),
        reads_t3_threads: watch::channel(false).0,
        saves_session_titles: watch::channel(false).0,
        records_coding_agents: watch::channel(false).0,
        program_readers: Mutex::new(Vec::new()),
        program_readers_stop: crate::process::Cancel::new(),
        recovery: pending.recovery.clone(),
        menu_bar: pending.menu_bar.clone(),
        restart: watch::channel(None).0,
    });
    let mut restart = session.restart.subscribe();
    let recovery = pending.recovery.clone();
    let reporting = client.clone();
    session.track(tokio::spawn(
        async move { recovery.report(&reporting).await },
    ));
    session.track(tokio::spawn(Collector::start(
        collected.clone(),
        client.clone(),
        session.scanner.clone(),
        session.collected_tools.subscribe(),
        session.dashboard_visible.subscribe(),
        session.saves_session_titles.subscribe(),
    )));
    session.track(tokio::spawn(crate::containers::report(
        client.clone(),
        session.watching_containers.subscribe(),
        refreshes,
        session.check_updates.clone(),
    )));
    session.track(tokio::spawn(live_usage::report(
        client.clone(),
        session.live_usage_seconds.subscribe(),
    )));
    session.track(tokio::spawn(
        pending.menu_bar.clone().read_from_hub(client.clone()),
    ));

    session.program_readers.lock().unwrap().extend([
        tokio::spawn(t3_code::report(
            client.clone(),
            session.reads_t3_threads.subscribe(),
            session.collected_tools.subscribe(),
            session.program_readers_stop.clone(),
        )),
        tokio::spawn(limits::report(
            client.clone(),
            session.limit_tools.subscribe(),
            session.limits_refresh.clone(),
            failing_limits.clone(),
            session.program_readers_stop.clone(),
        )),
        tokio::spawn(coding_agents::report(
            client.clone(),
            session.records_coding_agents.subscribe(),
            agent_versions.clone(),
            session.program_readers_stop.clone(),
        )),
    ]);

    let usage = {
        let client = client.clone();
        let reader = usage_reader.clone();
        let records_coding_agents = session.records_coding_agents.subscribe();
        let mut tailscale = NodeReader::default();
        let mut readiness = disk_use::Readiness::default();

        tokio::spawn(async move {
            loop {
                let mut usage = reader.read().await;
                if *records_coding_agents.borrow() {
                    usage.running_coding_agents = coding_agents::running_count().await;
                }
                if let Err(error) = client
                    .call(AgentRequest::ReportUsage {
                        tailscale_node: tailscale.read().await,
                        ready_to_measure_disk: readiness.sample(usage.live.cpu_used_share).await,
                        usage,
                    })
                    .await
                {
                    log::warning("Could not report system usage", error);
                }

                tokio::time::sleep(USAGE_INTERVAL).await;
            }
        })
    };
    // The owner may change the policy at any time, so each heartbeat checks it.
    let heartbeat = {
        let client = client.clone();
        let restart = session.restart.clone();
        let schedule = session.schedule.clone();
        let session = session.clone();
        let recovery = pending.recovery.clone();
        let menu_bar = pending.menu_bar.clone();

        tokio::spawn(async move {
            loop {
                match client.call(AgentRequest::Heartbeat(())).await {
                    Ok(_) => {
                        menu_bar.heard_from_hub();

                        let connected = schedule
                            .lock()
                            .unwrap()
                            .configured_at
                            .map(|at| at.elapsed());
                        if let Some(path) = recovery.heartbeat(connected) {
                            restart.send_replace(Some(path));
                            return;
                        }
                    }
                    Err(error) => log::warning("Could not send a heartbeat", error),
                }

                session.advertise().await;

                tokio::select! {
                    () = tokio::time::sleep(HEARTBEAT) => {}
                    () = menu_bar.visibility_changed() => {}
                }
            }
        })
    };
    let end = match client.stream(AgentRequest::Connect { info, capabilities }) {
        Err(error) => SessionEnd::Disconnected(error.to_string()),
        Ok(mut commands) => loop {
            let item = tokio::select! {
                item = commands.recv() => item,
                _ = client.dropped.cancelled() => break SessionEnd::Disconnected("The connection to the hub closed".into()),
                _ = stopping.cancelled() => break SessionEnd::Closed,
                // Ends as updated below, once running actions have finished.
                _ = restart.wait_for(Option::is_some) => break SessionEnd::Closed,
            };

            match item {
                Some(StreamItem::Value(_)) if check_pairing().is_err() => break SessionEnd::Closed,
                Some(StreamItem::Value(command)) => session.handle(command).await,
                Some(StreamItem::End(Ok(()))) => break SessionEnd::Closed,
                Some(StreamItem::End(Err(error))) if error.is_tagged("Unauthorised") => {
                    break SessionEnd::MachineRemoved;
                }
                Some(StreamItem::End(Err(RpcError::Disconnected))) | None => {
                    break SessionEnd::Disconnected("The connection to the hub closed".into());
                }
                Some(StreamItem::End(Err(error))) => {
                    break SessionEnd::Disconnected(error.to_string());
                }
            }
        },
    };

    usage.abort();
    heartbeat.abort();

    if matches!(end, SessionEnd::Disconnected(_)) {
        session.menu_bar.lost_hub();
    }

    session.shut_down().await;

    match session.restart.borrow().clone() {
        Some(executable) => SessionEnd::Updated(executable),
        None => end,
    }
}

pub async fn run_agent(shutdown: Cancel, recovery: Arc<update::Recovery>) -> AgentStopped {
    let stopping = shutdown.child();
    let running = stay_connected(stopping.clone(), recovery.clone());
    tokio::pin!(running);
    let result = tokio::select! {
        result = &mut running => result,
        () = async {
            while check_pairing().is_ok() {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        } => {
            stopping.cancel();
            match running.await {
                updated @ AgentStopped::Updated { .. } => updated,
                _ => AgentStopped::PairingChanged,
            }
        }
        Some(executable) = recovery.timeout() => {
            stopping.cancel();
            running.await;
            AgentStopped::Updated { executable }
        }
    };
    if shutdown.is_cancelled() {
        AgentStopped::Stopped
    } else {
        result
    }
}

async fn stay_connected(stopping: Cancel, recovery: Arc<update::Recovery>) -> AgentStopped {
    let config = match load_agent_config() {
        Err(error) => return AgentStopped::ConfigUnavailable(error),
        Ok(None) => return AgentStopped::NotPaired,
        Ok(Some(config)) => bind_pairing(config),
    };

    // An update may have added tiers this machine's owner hasn't decided yet.
    match record_policy_defaults() {
        Ok(defaulted) if !defaulted.is_empty() => {
            let names: Vec<&str> = defaulted.iter().map(|tier| tier.as_str()).collect();

            log::info(&format!(
                "Recorded the default for {} in {}",
                names.join(", "),
                policy_path()
            ));
        }
        Ok(_) => {}
        Err(error) => log::warning("Could not record the policy's defaults", error.message),
    }

    if let Err(error) = crate::store::list_trash(&default_trash_directory()) {
        log::warning("Could not prepare the trash", error);
    }

    let pending = Pending {
        reports: PendingReports::default(),
        menu_bar: MenuBar::start(&config.agent_url, recovery.installed.clone()),
        recovery,
    };
    let stopped = connect_during_recovery(
        crate::containers::service::recover_updates(),
        keep_connecting(config, &stopping, &pending),
    )
    .await;

    pending.menu_bar.stop().await;
    stopped
}

async fn connect_during_recovery<T>(
    recovery: impl Future<Output = ()>,
    connect: impl Future<Output = T>,
) -> T {
    tokio::pin!(connect);
    tokio::select! {
        biased;
        ()=recovery=>connect.await,
        result=&mut connect=>result,
    }
}

async fn keep_connecting(
    config: &AgentConfig,
    stopping: &Cancel,
    pending: &Pending,
) -> AgentStopped {
    let usage_reader = UsageReader::default();
    let failing_limits = FailingHomes::default();
    let agent_versions = AnsweredVersions::default();
    let collected = Progress::load(config).await;
    let mut delay = FIRST_RETRY_DELAY;

    loop {
        let started = Instant::now();

        match run_session(
            config,
            stopping,
            pending,
            &usage_reader,
            &failing_limits,
            &agent_versions,
            &collected,
        )
        .await
        {
            SessionEnd::MachineRemoved if check_pairing().is_err() => {
                return AgentStopped::PairingChanged;
            }
            SessionEnd::MachineRemoved => return AgentStopped::MachineRemoved,
            SessionEnd::Updated(executable) => return AgentStopped::Updated { executable },
            _ if stopping.is_cancelled() => return AgentStopped::Stopped,
            SessionEnd::Closed => log::info("The hub closed the connection"),
            SessionEnd::Disconnected(reason) => log::warning("Disconnected from hub", reason),
        }

        pending.menu_bar.lost_hub();

        if started.elapsed() > HEALTHY_CONNECTION {
            delay = FIRST_RETRY_DELAY;
        }

        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            _ = stopping.cancelled() => return AgentStopped::Stopped,
        }

        delay = (delay * 2).min(MAXIMUM_RETRY_DELAY);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn connects_before_recovery_finishes_and_recovers_without_the_hub() {
        let (started, recovering) = oneshot::channel();
        let (connected, ready) = oneshot::channel();
        let recovery = async {
            started.send(()).unwrap();
            ready.await.unwrap();
        };
        let connect = async {
            recovering.await.unwrap();
            connected.send(()).unwrap();
        };
        tokio::time::timeout(
            Duration::from_secs(1),
            connect_during_recovery(recovery, connect),
        )
        .await
        .unwrap();
    }

    #[test]
    fn rejects_invalid_commands_and_identifies_runs_to_fail() {
        let invalid_action = json!({"_tag": "RunAction", "runId": "r1", "request": {"_tag": "Teleport", "path": "/p"}});
        let invalid_command = json!({"_tag": "Defragment"});
        let empty_branches = json!({"_tag": "RunAction", "runId": "r2", "request": {"_tag": "DeleteBranches", "path": "/p", "branches": []}});

        assert_eq!(
            read_command(invalid_action).unwrap_err(),
            Unreadable {
                tag: "RunAction".into(),
                run_id: Some("r1".into())
            }
        );
        assert_eq!(
            read_command(invalid_command).unwrap_err(),
            Unreadable {
                tag: "Defragment".into(),
                run_id: None
            }
        );
        assert_eq!(
            read_command(empty_branches).unwrap_err().run_id.as_deref(),
            Some("r2")
        );
        assert!(matches!(
            read_command(json!({"_tag": "CancelAction", "runId": "r3"})),
            Ok(HubCommand::CancelAction { .. })
        ));
    }
}
