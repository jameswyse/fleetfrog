use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::sync::{Notify, mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::actions::archive::Folders;
use crate::actions::runner::{ActionRunner, PendingReports};
use crate::cancel::Cancel;
use crate::coding_agents::{self, AnsweredVersions};
use crate::config::AgentConfig;
use crate::disk_use::{self, MeasuredFolders, package_caches};
use crate::folders::create_repository_folder;
use crate::history::{Collector, Progress};
use crate::hub::rpc::HubClient;
use crate::limits::{self, FailingHomes};
use crate::log;
use crate::menu_bar::MenuBar;
use crate::policy::{AgentPolicy, load_policy, policy_path, record_policy_defaults};
use crate::private_folders::{self, Boundaries, PrivateFolders};
use crate::program_reports::ProgramReports;
use crate::protocol::{
    ActionUpdate, AgentCapabilities, AgentRequest, AgentSchedule, Configuration, CoreRequest,
    DiskUseResult, FolderOutcome, HistoryTool, HubCommand, MachineInfo, ReportedPermissions,
    SystemUsage, Tier, failed,
};
use crate::scanner::Scanner;
use crate::silent_drives::{NOT_ANSWERING, Silent, ask, until_answering};
use crate::store::default_trash_directory;
use crate::t3_code::{self, projects};
use crate::tailscale::NodeReader;
use crate::update;

const SHORTEST_WAIT_FOR_SILENT_FOLDERS: Duration = Duration::from_secs(5 * 60);
/// How long an ending session waits for an inspection to finish once its fetch has stopped.
const INSPECTION_STOP: Duration = Duration::from_secs(5);
pub use crate::update::Recovery;

pub type Replacement = PathBuf;

fn read_capabilities(menu_bar: &MenuBar) -> AgentCapabilities {
    let policy = crate::management::snapshot();
    let allowed_tiers = policy
        .as_ref()
        .map(|(policy, _)| policy.allowed_tiers.clone())
        .unwrap_or_default();

    AgentCapabilities {
        settings: policy.as_ref().ok().and_then(|(_, status)| status.clone()),
        history_tools: HistoryTool::ALL.to_vec(),
        policy_readable: policy.is_ok(),
        permissions: ReportedPermissions {
            repositories: allowed_tiers.contains(&Tier::Repositories),
            t3_projects: allowed_tiers.contains(&Tier::T3Projects),
            skills: allowed_tiers.contains(&Tier::Skills),
            library_folders: allowed_tiers.contains(&Tier::LibraryFolders),
        },
        allowed_tiers: allowed_tiers
            .into_iter()
            .filter(|tier| {
                !matches!(
                    tier,
                    Tier::Repositories | Tier::T3Projects | Tier::Skills | Tier::LibraryFolders
                )
            })
            .collect(),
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
        cleans_package_caches: true,
        sends_project_files: true,
        deletes_archives: true,
        finds_borrowing_clones: true,
        shared_archive: std::fs::read_dir(crate::paths::home()).is_ok_and(|entries| {
            entries
                .flatten()
                .any(|entry| entry.file_name() == "FleetFrog Archive")
        }),
        menu_bar_visible: menu_bar.visible(),
        link_group: crate::transfer::access::link_group(),
        library_folders: crate::library_folders::shared::allowed().map(|shared| shared.paths()),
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

fn permitted(mut configuration: Configuration, policy: &AgentPolicy) -> Configuration {
    if !policy.allows(Tier::Repositories) {
        configuration.discovery_roots.clear();
        configuration.archive_folder = None;
    }
    configuration.records_coding_agents &= policy.allows(Tier::Sessions);
    configuration.reads_t3_threads &= policy.allows(Tier::Sessions);
    configuration.skills = configuration.skills.filter(|_| policy.allows(Tier::Skills));
    configuration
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

pub struct Session {
    client: Arc<HubClient>,
    advertised: tokio::sync::Mutex<AgentCapabilities>,
    scanner: Arc<Scanner>,
    runner: ActionRunner,
    folders: Arc<Mutex<Folders>>,
    home: String,
    requested: Mutex<Option<Configuration>>,
    schedule: Arc<Mutex<Schedule>>,
    /// Scans, which run in the session rather than under a timer, so restarting the timers never
    /// cuts one short.
    tasks: Mutex<Vec<tokio::task::AbortHandle>>,
    /// Inspections, which the runner stops when the session ends, so any fetch stops cleanly.
    inspections: Mutex<Vec<JoinHandle<()>>>,
    disk_use: Mutex<Cancel>,
    cache_scan: Mutex<Option<(String, Cancel)>>,
    collected_tools: watch::Sender<Vec<HistoryTool>>,
    dashboard_visible: watch::Sender<bool>,
    limit_tools: watch::Sender<Vec<HistoryTool>>,
    limits_refresh: Arc<Notify>,
    watching_containers: watch::Sender<Option<bool>>,
    check_updates: Arc<Notify>,
    refresh_containers: mpsc::Sender<crate::containers::Refresh>,
    changes: Mutex<Vec<JoinHandle<()>>>,
    log_reads: Mutex<std::collections::HashMap<String, tokio::task::AbortHandle>>,
    reads_t3_threads: watch::Sender<bool>,
    saves_session_titles: watch::Sender<bool>,
    missing_session_seconds: watch::Sender<Option<u64>>,
    records_coding_agents: watch::Sender<bool>,
    skills: watch::Sender<Option<crate::skills::Wanted>>,
    program_reports: ProgramReports,
    program_readers: Mutex<Vec<JoinHandle<()>>>,
    stopping: crate::cancel::Cancel,
    recovery: Arc<Recovery>,
    menu_bar: MenuBar,
    restart: watch::Sender<Option<PathBuf>>,
}

fn private_folders_while_sharing_names() -> Option<PrivateFolders> {
    load_policy()
        .is_ok_and(|policy| policy.allows(Tier::Repositories))
        .then(|| private_folders::load().ok())
        .flatten()
}

impl Session {
    pub async fn advertise(self: &Arc<Self>) {
        let mut advertised = self.advertised.lock().await;
        let current = read_capabilities(&self.menu_bar);
        if current == *advertised || (current.policy_readable && current.settings.is_none()) {
            return;
        }

        warn_if_unreadable(&current);
        if !current.allowed_tiers.contains(&Tier::Sessions) {
            self.reads_t3_threads.send_replace(false);
            self.records_coding_agents.send_replace(false);
            self.program_reports.finish().await;
        }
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
        self.apply_configuration();
    }

    fn apply_configuration(self: &Arc<Self>) {
        let requested = self.requested.lock().unwrap();
        let Some(requested) = requested.clone() else {
            return;
        };
        let nothing_allowed = AgentPolicy {
            allowed_tiers: Vec::new(),
        };
        let policy = load_policy().unwrap_or(nothing_allowed);
        self.configure(permitted(requested, &policy));
    }

    fn configure(self: &Arc<Self>, next: Configuration) {
        self.reads_t3_threads.send_replace(next.reads_t3_threads);
        self.saves_session_titles
            .send_replace(next.saves_session_titles);
        self.missing_session_seconds
            .send_replace(next.missing_session_seconds);
        self.records_coding_agents
            .send_replace(next.records_coding_agents);
        self.skills.send_if_modified(|skills| {
            let changed = *skills != next.skills;
            skills.clone_from(&next.skills);
            changed
        });
        self.watching_containers.send_if_modified(|watching| {
            std::mem::replace(watching, next.watching_containers) != next.watching_containers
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

                let has_repositories = !current.discovery_roots.is_empty();
                async move {
                    if has_repositories {
                        session.scanner.enable_github().await;
                    }
                    session.scanner.keep_github_current(&schedule).await;
                }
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
            .discover(Duration::from_secs(current.schedule.github_seconds))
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
            self.finish_before_stopping(task);
        }
    }

    fn answer_t3_projects(self: &Arc<Self>, request_id: String, request: projects::Request) {
        let session = self.clone();

        self.finish_before_stopping(tokio::spawn(async move {
            let repositories = async {
                session
                    .stopping
                    .unless_cancelled(session.runner.wait_for_discovery())
                    .await;
                session
                    .scanner
                    .locations()
                    .into_iter()
                    .map(|location| location.path)
                    .collect()
            };
            let reply = projects::answer(request, repositories, &session.stopping).await;

            if let Err(error) = session
                .client
                .call(AgentRequest::ReportT3Projects { request_id, reply })
                .await
            {
                log::warning("Could not report T3 Code projects", error);
            }
        }));
    }

    fn finish_before_stopping(&self, task: JoinHandle<()>) {
        let mut changes = self.changes.lock().unwrap();

        changes.retain(|change| !change.is_finished());
        changes.push(task);
    }

    pub async fn handle(self: &Arc<Self>, received: Value) {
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
                *self.requested.lock().unwrap() = Some(next);
                self.apply_configuration();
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
            HubCommand::MeasurePackageCaches { request_id } => {
                self.apply_configuration();
                let stop = Cancel::new();
                if let Some((_, old)) = self
                    .cache_scan
                    .lock()
                    .unwrap()
                    .replace((request_id.clone(), stop.clone()))
                {
                    old.cancel();
                }
                let client = self.client.clone();
                let scanner = self.scanner.clone();
                self.track(tokio::spawn(async move {
                    let result = stop
                        .unless_cancelled(package_caches::scan(&scanner, &stop))
                        .await
                        .unwrap_or_else(|| {
                            package_caches::skipped(
                                "The scan stopped. Scan again to check the caches.",
                            )
                        });
                    let _ = client
                        .call(AgentRequest::ReportPackageCaches { request_id, result })
                        .await;
                }));
            }
            HubCommand::StopMeasuringPackageCaches { request_id } => {
                if let Some((id, stop)) = self.cache_scan.lock().unwrap().as_ref()
                    && *id == request_id
                {
                    stop.cancel();
                }
            }
            HubCommand::CleanPackageCache {
                request_id,
                tool,
                stamp,
            } => {
                self.apply_configuration();
                let client = self.client.clone();
                let stop = self.stopping.child();
                let scanner = self.scanner.clone();
                self.finish_before_stopping(tokio::spawn(async move {
                    let result = package_caches::clean(&scanner, tool, &stamp, &stop).await;
                    let _ = client
                        .call(AgentRequest::ReportPackageCaches { request_id, result })
                        .await;
                }));
            }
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
            HubCommand::ReadLibraryFolder {
                request_id,
                request,
            } => {
                let client = self.client.clone();
                self.track(tokio::spawn(async move {
                    let reply = crate::library_folders::answer(request).await;
                    if let Err(error) = client
                        .call(AgentRequest::ReportLibraryFolder { request_id, reply })
                        .await
                    {
                        log::warning("Could not report a Library folder", error);
                    }
                }));
            }
            HubCommand::T3Projects {
                request_id,
                request,
            } => self.answer_t3_projects(request_id, request),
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
                borrowing_clones,
            } => {
                let session = self.clone();

                let mut inspections = self.inspections.lock().unwrap();

                inspections.retain(|inspection| !inspection.is_finished());
                inspections.push(tokio::spawn(async move {
                    let result = if borrowing_clones.unwrap_or(false) {
                        session.runner.find_borrowing_clones(&path).await
                    } else {
                        session
                            .runner
                            .inspect(
                                &path,
                                worktree.as_deref(),
                                local_only.unwrap_or(false),
                                shared_archive.unwrap_or(false),
                            )
                            .await
                    };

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

                let policy = load_policy().ok();
                let allows = |tier| policy.as_ref().is_some_and(|policy| policy.allows(tier));
                let may_read_sessions = !repositories_only && allows(Tier::Sessions);
                let (checkouts, archive, trash) = if allows(Tier::Repositories) {
                    let folders = session.folders.lock().unwrap().clone();

                    (
                        session.scanner.locations(),
                        folders.resolve().await.archive,
                        Some(default_trash_directory()),
                    )
                } else {
                    (Vec::new(), None, None)
                };

                let private_folders = private_folders_while_sharing_names();
                let boundaries = match &private_folders {
                    Some(folders) => Some(folders.boundaries().await),
                    None => None,
                };

                let mut measured = disk_use::measure(
                    MeasuredFolders {
                        checkouts,
                        archive,
                        trash,
                        home: session.home.clone(),
                        sessions: may_read_sessions
                            .then(disk_use::session_places)
                            .unwrap_or_default(),
                        may_name_folders_except: boundaries.as_ref().map(Boundaries::paths),
                    },
                    &stop,
                    repositories_only,
                )
                .await;

                if let Some(DiskUseResult::Measured { r#use }) = &mut measured {
                    if let (Some(private), Some(large_items)) =
                        (&boundaries, &mut r#use.large_items)
                        && !private.is_empty()
                    {
                        disk_use::leave_out_worktrees_of(private, large_items).await;
                    }
                    if private_folders_while_sharing_names() != private_folders {
                        r#use.large_items = None;
                    }
                }

                measured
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
                        .call(CoreRequest::ReportUpdateFailure { version, message, rolled_back: None })
                        .await
                    {
                        log::warning("Could not report the failed update", error);
                    }
                }
            }
        }));
    }

    pub async fn shut_down(&self) {
        if let Some(timers) = self.schedule.lock().unwrap().timers.take() {
            timers.abort();
        }

        self.disk_use.lock().unwrap().cancel();

        // Scans only read, so they stop at once.
        for task in std::mem::take(&mut *self.tasks.lock().unwrap()) {
            task.abort();
        }

        self.stopping.cancel();
        if let Some((_, stop)) = self.cache_scan.lock().unwrap().take() {
            stop.cancel();
        }

        let program_readers = std::mem::take(&mut *self.program_readers.lock().unwrap());

        for reader in program_readers {
            let _ = reader.await;
        }

        // Stopping the runner stops the actions that can stop, and any fetch an inspection is
        // running, then waits for the rest.
        self.runner.shut_down().await;
        let changes = std::mem::take(&mut *self.changes.lock().unwrap());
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
    }

    pub fn heard_from_hub(&self) {
        self.menu_bar.heard_from_hub();

        let connected = self
            .schedule
            .lock()
            .unwrap()
            .configured_at
            .map(|at| at.elapsed());

        if let Some(path) = self.recovery.heartbeat(connected) {
            self.restart.send_replace(Some(path));
        }
    }

    pub async fn capabilities_may_have_changed(&self) {
        self.menu_bar.visibility_changed().await;
    }

    pub async fn ready_to_restart(&self) {
        let _ = self.restart.subscribe().wait_for(Option::is_some).await;
    }

    pub fn replacement(&self) -> Option<Replacement> {
        self.restart.borrow().clone()
    }

    pub fn usage_reports(&self) -> UsageReports {
        UsageReports {
            tailscale: NodeReader::default(),
            readiness: disk_use::Readiness::default(),
        }
    }
}

pub struct UsageReports {
    tailscale: NodeReader,
    readiness: disk_use::Readiness,
}

impl UsageReports {
    pub async fn complete(&mut self, usage: SystemUsage) -> CoreRequest {
        CoreRequest::ReportUsage {
            tailscale_node: self.tailscale.read().await,
            ready_to_measure_disk: self.readiness.sample(usage.live.cpu_used_share).await,
            usage,
        }
    }
}

pub struct Features {
    reports: PendingReports,
    recovery: Arc<Recovery>,
    menu_bar: MenuBar,
    failing_limits: FailingHomes,
    agent_versions: AnsweredVersions,
    collected: Arc<tokio::sync::Mutex<Progress>>,
}

impl Features {
    pub async fn start(config: &AgentConfig, recovery: Arc<Recovery>) -> Features {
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

        Features {
            reports: PendingReports::default(),
            menu_bar: MenuBar::start(&config.agent_url, recovery.installed.clone()),
            recovery,
            failing_limits: FailingHomes::default(),
            agent_versions: AnsweredVersions::default(),
            collected: Progress::load(config).await,
        }
    }

    pub async fn recover_beside<T>(&self, connect: impl Future<Output = T>) -> T {
        connect_during_recovery(crate::containers::service::recover_updates(), connect).await
    }

    pub async fn prepare(&self, client: &HubClient) {
        self.reports.replay(client).await;
    }

    pub fn lost_hub(&self) {
        self.menu_bar.lost_hub();
    }

    pub async fn stop(&self) {
        self.menu_bar.stop().await;
    }

    pub fn begin(&self, client: &Arc<HubClient>, info: &mut MachineInfo) -> (Arc<Session>, Value) {
        let folders = Arc::new(Mutex::new(Folders::default()));
        let capabilities = read_capabilities(&self.menu_bar);
        warn_if_unreadable(&capabilities);
        if !capabilities.permissions.repositories {
            info.hide_repositories();
        }
        let scanner = Arc::new(Scanner::new(
            client.clone(),
            capabilities
                .permissions
                .repositories
                .then_some(&info.github_cli),
            default_trash_directory(),
            folders.clone(),
        ));
        let runner = ActionRunner::new(
            scanner.clone(),
            client.clone(),
            folders.clone(),
            default_trash_directory(),
            self.reports.clone(),
            self.menu_bar.clone(),
        );
        let (refresh_containers, refreshes) = mpsc::channel(1);
        let session = Arc::new(Session {
            advertised: tokio::sync::Mutex::new(capabilities.clone()),
            client: client.clone(),
            scanner,
            runner,
            folders,
            home: info.home_directory.clone(),
            requested: Mutex::default(),
            schedule: Arc::new(Mutex::new(Schedule {
                configuration: None,
                configured_at: None,
                last_discovery: None,
                timers: None,
            })),
            tasks: Mutex::new(Vec::new()),
            inspections: Mutex::new(Vec::new()),
            disk_use: Mutex::new(Cancel::new()),
            cache_scan: Mutex::default(),
            collected_tools: watch::channel(Vec::new()).0,
            dashboard_visible: watch::channel(false).0,
            limit_tools: watch::channel(Vec::new()).0,
            limits_refresh: Arc::default(),
            watching_containers: watch::channel(None).0,
            check_updates: Arc::default(),
            refresh_containers,
            changes: Mutex::default(),
            log_reads: Mutex::default(),
            reads_t3_threads: watch::channel(false).0,
            saves_session_titles: watch::channel(false).0,
            missing_session_seconds: watch::channel(None).0,
            records_coding_agents: watch::channel(false).0,
            skills: watch::channel(None).0,
            program_reports: ProgramReports::default(),
            program_readers: Mutex::new(Vec::new()),
            stopping: crate::cancel::Cancel::new(),
            recovery: self.recovery.clone(),
            menu_bar: self.menu_bar.clone(),
            restart: watch::channel(None).0,
        });
        let recovery = self.recovery.clone();
        let reporting = client.clone();
        session.track(tokio::spawn(
            async move { recovery.report(&reporting).await },
        ));
        session.track(tokio::spawn(Collector::start(
            self.collected.clone(),
            client.clone(),
            session.scanner.clone(),
            session.collected_tools.subscribe(),
            session.dashboard_visible.subscribe(),
            session.saves_session_titles.subscribe(),
            session.missing_session_seconds.subscribe(),
        )));
        session.track(tokio::spawn(crate::containers::report(
            client.clone(),
            session.watching_containers.subscribe(),
            refreshes,
            session.check_updates.clone(),
        )));
        session.track(tokio::spawn(
            self.menu_bar.clone().read_from_hub(client.clone()),
        ));

        session.program_readers.lock().unwrap().extend([
            tokio::spawn(t3_code::report(
                client.clone(),
                session.program_reports.clone(),
                session.reads_t3_threads.subscribe(),
                session.collected_tools.subscribe(),
                session.stopping.clone(),
            )),
            tokio::spawn(limits::report(
                client.clone(),
                session.limit_tools.subscribe(),
                session.limits_refresh.clone(),
                self.failing_limits.clone(),
                session.stopping.clone(),
            )),
            tokio::spawn(crate::skills::sync(
                client.clone(),
                session.skills.subscribe(),
                session.stopping.clone(),
            )),
            tokio::spawn(coding_agents::report(
                client.clone(),
                session.program_reports.clone(),
                session.records_coding_agents.subscribe(),
                self.agent_versions.clone(),
                session.stopping.clone(),
            )),
        ]);

        let advertised = json!(capabilities);

        (session, advertised)
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn configuration() -> Configuration {
        serde_json::from_value(json!({
            "discoveryRoots": ["/code"],
            "schedule": {"statusSeconds": 10, "discoverySeconds": 600, "githubSeconds": 300},
            "archiveFolder": "/archive",
            "collectSessions": ["codex"],
            "recordsCodingAgents": true,
            "skills": {"version": 1, "checksum": "a".repeat(64)}
        }))
        .unwrap()
    }

    #[test]
    fn features_the_owner_turned_off_are_left_out_of_what_the_hub_asked_for() {
        let policy = |allowed_tiers: &[Tier]| AgentPolicy {
            allowed_tiers: allowed_tiers.to_vec(),
        };
        let everything = permitted(
            configuration(),
            &policy(&[Tier::Repositories, Tier::Sessions, Tier::Skills]),
        );
        let without_repositories = permitted(configuration(), &policy(&[Tier::Sessions]));
        let without_sessions = permitted(configuration(), &policy(&[Tier::Repositories]));

        assert_eq!(everything, configuration());
        assert!(without_repositories.discovery_roots.is_empty());
        assert_eq!(without_repositories.archive_folder, None);
        assert!(without_repositories.records_coding_agents);
        assert_eq!(without_sessions.discovery_roots, ["/code"]);
        assert!(!without_sessions.records_coding_agents);
        assert_eq!(without_sessions.skills, None);
    }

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
