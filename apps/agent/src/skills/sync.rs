use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use tokio::sync::{Mutex, watch};

use super::disk::{self, Folder};
use super::install::{Home, Staging, relative_folder};
use super::record::{Record, record_path};
use super::{
    Item, ItemReport, List, Report, SkillFile, State, Wanted, WantedReport, is_instruction_file,
};
use crate::cancel::Cancel;
use crate::history::sources::codex_homes;
use crate::hub::rpc::HubClient;
use crate::policy::load_policy;
use crate::protocol::{AgentRequest, Tier};
use crate::{log, paths};

const BETWEEN_CHECKS: Duration = Duration::from_secs(15 * 60);
const BEFORE_RETRYING: Duration = Duration::from_secs(60);

static ONE_AT_A_TIME: Mutex<()> = Mutex::const_new(());

pub async fn sync(
    client: Arc<HubClient>,
    mut wanted: watch::Receiver<Option<Wanted>>,
    stopping: Cancel,
) {
    let mut list = None;

    loop {
        let current = wanted.borrow_and_update().clone();
        let pause = match current {
            None => BETWEEN_CHECKS,
            Some(current) => {
                let _turn = ONE_AT_A_TIME.lock().await;

                match check(&client, &current, &mut list, &stopping).await {
                    Ok(()) => BETWEEN_CHECKS,
                    Err(error) => {
                        log::warning("Could not update skills", error);
                        BEFORE_RETRYING
                    }
                }
            }
        };

        tokio::select! {
            () = stopping.cancelled() => return,
            changed = wanted.changed() => if changed.is_err() { return },
            () = tokio::time::sleep(pause) => {}
        }
    }
}

async fn read_list(client: &HubClient) -> Result<List, String> {
    let list: Option<List> = client
        .call(AgentRequest::ReadSkillList {})
        .await
        .map_err(|error| error.to_string())
        .and_then(|reply| serde_json::from_value(reply).map_err(|error| error.to_string()))?;

    list.filter(List::is_safe)
        .ok_or_else(|| "The hub sent a list of skills this agent can't use.".into())
}

async fn fetch(client: &HubClient, staging: &Staging, file: &SkillFile) -> Result<(), String> {
    let unsaved = |error: std::io::Error| format!("Couldn't save {}: {error}", file.path);

    while let Some(offset) = staging.downloaded(file).map_err(unsaved)? {
        let reply = client
            .call(AgentRequest::ReadSkillContents {
                checksum: file.checksum.clone(),
                offset,
            })
            .await
            .map_err(|error| error.to_string())?;
        let piece = reply
            .as_str()
            .and_then(|contents| STANDARD.decode(contents).ok())
            .filter(|piece| !piece.is_empty() && piece.len() as u64 <= file.size - offset)
            .ok_or_else(|| format!("The hub sent the wrong contents for {}.", file.path))?;

        staging.append(file, &piece).map_err(unsaved)?;
    }

    Ok(())
}

async fn check(
    client: &HubClient,
    wanted: &Wanted,
    saved: &mut Option<List>,
    stopping: &Cancel,
) -> Result<(), String> {
    let prepared = stopping
        .unless_cancelled(async {
            if saved.as_ref().is_none_or(|list| list.wanted != *wanted) {
                *saved = Some(read_list(client).await?);
            }

            let list = saved.clone().ok_or("The hub has no skills.")?;
            let staging = download(client, &list).await?;

            Ok::<_, String>((list, staging))
        })
        .await;
    let Some(prepared) = prepared else {
        return Ok(());
    };
    let (list, staging) = prepared?;
    let report = tokio::task::spawn_blocking(move || {
        load_policy()
            .is_ok_and(|policy| policy.allows(Tier::Skills))
            .then(|| {
                install(
                    &PathBuf::from(paths::home()),
                    &list,
                    staging,
                    &codex_homes(),
                    Record::load(record_path()),
                )
            })
    })
    .await
    .map_err(|error| error.to_string())?;

    let Some(report) = report else {
        return Ok(());
    };

    client
        .call(AgentRequest::ReportSkills { report })
        .await
        .map(|_| ())
        .map_err(|error| error.to_string())
}

async fn download(client: &HubClient, list: &List) -> Result<Result<Staging, String>, String> {
    let home = PathBuf::from(paths::home());
    let needed = needed_files(&home, list).await?;
    let staging = match Staging::open(&Home(&home), needed.values()) {
        Ok(staging) => staging,
        Err(problem) => return Ok(Err(problem)),
    };

    for file in needed.values() {
        fetch(client, &staging, file).await?;
    }

    Ok(Ok(staging))
}

async fn needed_files(
    home: &std::path::Path,
    list: &List,
) -> Result<BTreeMap<String, SkillFile>, String> {
    let home = home.to_path_buf();
    let items = list.items.clone();

    tokio::task::spawn_blocking(move || {
        let record = Record::load(record_path());

        items
            .iter()
            .filter_map(|item| Home(&home).needs(item, record.versions(&item.name)).ok())
            .flatten()
            .map(|file| (file.checksum.clone(), file.clone()))
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

pub fn install(
    home: &std::path::Path,
    list: &List,
    staging: Result<Staging, String>,
    codex_homes: &[PathBuf],
    mut record: Record,
) -> Report {
    let home = Home(home);

    for name in record.names() {
        if list.items.iter().any(|item| item.name == name) {
            continue;
        }

        match home.settle(&name, None, &mut record, &staging) {
            Ok(_) if home.has(&name) => {}
            Ok(_) if name == "AGENTS.md" => home.unlink_codex(codex_homes),
            Ok(_) => home.unlink_skill(&name),
            Err(error) => log::warning(&format!("Could not remove {name}"), error),
        }
    }

    let mut overrides = Vec::new();
    let items = list
        .items
        .iter()
        .map(|item| {
            let state = home
                .settle(&item.name, Some(item), &mut record, &staging)
                .unwrap_or_else(|message| State::Failed { message });
            let managed = record.was_installed(&item.name);
            let unlinked = match item.name.as_str() {
                _ if !managed => Vec::new(),
                "AGENTS.md" => {
                    let codex = home.link_codex(codex_homes);

                    overrides = codex.overrides;
                    codex.unlinked
                }
                "CLAUDE.md" => Vec::new(),
                skill => home.link_skill(skill),
            };

            report(&home, item, state, &record, unlinked)
        })
        .collect::<Vec<_>>();

    if let Ok(staging) = staging
        && !items
            .iter()
            .any(|item| matches!(item.state, State::Failed { .. }))
    {
        staging.clear();
    }

    Report {
        wanted: WantedReport {
            version: list.wanted.version,
            checksum: list.wanted.checksum.clone(),
        },
        items,
        overrides,
    }
}

fn report(
    home: &Home,
    item: &Item,
    state: State,
    record: &Record,
    unlinked: Vec<String>,
) -> ItemReport {
    let versions = record.versions(&item.name);
    let folder = relative_folder(&item.name);
    let extras = if versions.is_empty()
        || is_instruction_file(&item.name)
        || !matches!(disk::folder(home.0, &folder), Ok(Folder::Real))
    {
        Vec::new()
    } else {
        disk::extras(&home.0.join(folder), |path| {
            versions
                .iter()
                .flat_map(|version| &version.files)
                .any(|file| file.path == path)
        })
    };

    ItemReport {
        name: item.name.clone(),
        installed: record
            .installed(&item.name)
            .map(|installed| installed.checksum.clone()),
        state,
        extras,
        unlinked,
    }
}
