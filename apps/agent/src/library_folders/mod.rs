mod reading;
pub mod shared;
#[cfg(test)]
mod tests;

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::paths;
use crate::private_folders;
use crate::silent_drives::ask;
use reading::Entry;
pub use reading::Problem;

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum Request {
    List {
        folder: String,
        path: String,
        #[serde(default)]
        after: usize,
    },
    Read {
        folder: String,
        path: String,
        offset: u64,
        #[serde(default)]
        #[cfg_attr(test, serde(skip_serializing_if = "Option::is_none"))]
        stamp: Option<String>,
    },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Debug)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum Reply {
    Listed {
        entries: Vec<Entry>,
        next: Option<usize>,
    },
    Read {
        bytes: String,
        size: u64,
        modified: String,
        stamp: String,
    },
    Failed {
        problem: Problem,
    },
}

impl Request {
    fn place(&self) -> (&str, &str) {
        match self {
            Request::List { folder, path, .. } | Request::Read { folder, path, .. } => {
                (folder, path)
            }
        }
    }
}

async fn read(request: Request) -> Result<Reply, Problem> {
    let (folder, path) = request.place();
    let shared = shared::allowed().ok_or(Problem::NotAllowed)?;
    let covered = shared.covering(folder).ok_or(Problem::NotShared)?;
    let inside = [covered.inside.as_str(), path]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    let place = covered.root.path.clone();
    let asked = paths::join(&place, &inside);
    let kept_private = private_folders::load()
        .map_err(|_| Problem::Unreadable)?
        .boundaries()
        .await;
    if kept_private.hold([&asked]) {
        return Err(Problem::Missing);
    }
    let mut kept = HashSet::new();
    for folder in kept_private.paths() {
        let drive = folder.to_string_lossy().into_owned();
        let found = ask(&drive, move || reading::identity(folder)).await;
        kept.extend(found.ok().flatten());
    }
    ask(&place, move || match request {
        Request::List { after, .. } => {
            reading::list(&covered.root, &inside, after, &kept).map(|page| Reply::Listed {
                entries: page
                    .entries
                    .into_iter()
                    .filter(|entry| !kept_private.hold([&paths::join(&asked, &entry.name)]))
                    .collect(),
                next: page.next,
            })
        }
        Request::Read { offset, stamp, .. } => {
            reading::read(&covered.root, &inside, offset, stamp.as_deref(), &kept).map(|piece| {
                Reply::Read {
                    bytes: piece.bytes,
                    size: piece.size,
                    modified: piece.modified,
                    stamp: piece.stamp,
                }
            })
        }
    })
    .await
    .map_err(|_| Problem::Unreadable)?
}

pub async fn answer(request: Request) -> Reply {
    static READING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let Ok(_permit) = READING.try_acquire() else {
        return Reply::Failed {
            problem: Problem::Busy,
        };
    };
    read(request)
        .await
        .unwrap_or_else(|problem| Reply::Failed { problem })
}
