use std::path::{Path, PathBuf};

use futures_util::{StreamExt, stream};

use crate::discovery::by_repository;
use crate::git::{CheckoutLocation, capped};
use crate::process::{CommandFailed, run_git};
use crate::protocol::{Capped, Worktree};
use crate::silent_drives::{PLACES_ASKED_AT_ONCE, ask};

pub async fn borrowed_from(repository: &str) -> Result<Vec<PathBuf>, CommandFailed> {
    let counts = run_git(
        repository,
        &["-c", "core.quotePath=false", "count-objects", "-v"],
    )
    .await?;
    Ok(counts
        .lines()
        .filter_map(|line| line.strip_prefix("alternate: "))
        .map(PathBuf::from)
        .collect())
}

pub async fn borrowing_clones(
    lender: &CheckoutLocation,
    known: &[CheckoutLocation],
) -> Capped<String> {
    let clones = stream::iter(by_repository(known))
        .map(async |(common, checkouts)| {
            if common == lender.common_directory || Path::new(&common).starts_with(&lender.path) {
                return None;
            }
            let clone = checkouts
                .iter()
                .find(|checkout| checkout.worktree == Worktree::Main)
                .or(checkouts.first())?;
            let listed = Path::new(&common).join("objects/info/alternates");
            if !ask(&common, move || listed.exists()).await.ok()? {
                return None;
            }
            let sources = borrowed_from(&clone.path).await.ok()?;
            let lent = PathBuf::from(&lender.path);
            ask(&common, move || {
                let lent = lent.canonicalize().ok()?;
                sources
                    .iter()
                    .filter_map(|source| source.canonicalize().ok())
                    .any(|source| source.starts_with(&lent))
                    .then_some(())
            })
            .await
            .ok()??;
            Some(clone.path.clone())
        })
        .buffered(PLACES_ASKED_AT_ONCE)
        .filter_map(std::future::ready)
        .collect()
        .await;
    capped(clones)
}
