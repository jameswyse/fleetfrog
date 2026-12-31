use std::collections::HashSet;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use crate::cancel::Cancel;
use crate::scanner::Scanner;

fn registered(store: &Path) -> io::Result<HashSet<PathBuf>> {
    let projects = store.join("projects");
    if !projects.try_exists()? {
        return Ok(HashSet::new());
    }
    let mut registered = HashSet::new();
    for entry in fs::read_dir(&projects)? {
        let entry = entry?;
        if entry.file_type()?.is_symlink() {
            let target = projects.join(entry.path().read_link()?);
            let project = match target.canonicalize() {
                Ok(project) => project,
                Err(error) if error.kind() == ErrorKind::NotFound => {
                    PathBuf::from(crate::paths::normalize(&target.to_string_lossy()))
                }
                Err(error) => return Err(error),
            };
            registered.insert(project);
        }
    }
    Ok(registered)
}

fn uses_links(folder: &Path, links: &Path, top: bool) -> io::Result<bool> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let path = entry.path();
        let name = entry.file_name();
        if kind.is_symlink() {
            match path.canonicalize() {
                Ok(target) if target.starts_with(links) => return Ok(true),
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
                _ => {}
            }
        } else if top
            && kind.is_dir()
            && (name == ".bin"
                || name == ".pnpm-tools"
                || name.as_encoded_bytes().starts_with(b"@"))
            && uses_links(&path, links, false)?
        {
            return Ok(true);
        } else if top && kind.is_file() && name == ".modules.yaml" {
            if entry.metadata()?.len() > 8 * 1024 * 1024 {
                return Err(io::Error::from(ErrorKind::InvalidData));
            }
            if let Ok(state) = serde_json::from_slice::<serde_json::Value>(&fs::read(path)?)
                && let Some(dir) = state["virtualStoreDir"].as_str()
                && folder
                    .join(dir)
                    .canonicalize()
                    .is_ok_and(|dir| dir == links)
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn workspace_includes(registered: &HashSet<PathBuf>, project: &Path) -> bool {
    project
        .ancestors()
        .skip(1)
        .filter(|root| registered.contains(*root))
        .any(|root| {
            let state = root.join("node_modules/.pnpm-workspace-state-v1.json");
            if !state
                .symlink_metadata()
                .is_ok_and(|info| info.is_file() && info.len() < 8 * 1024 * 1024)
            {
                return false;
            }
            fs::read(state)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                .is_some_and(|state| {
                    project
                        .to_str()
                        .is_some_and(|name| state["projects"].get(name).is_some())
                })
        })
}

async fn candidates(checkout: &str) -> io::Result<HashSet<String>> {
    let tracked = crate::process::run_tool_bytes(
        "git",
        checkout,
        &[
            "ls-files",
            "-z",
            "--",
            ":(glob)**/package.json",
            ":(glob)**/pnpm-lock.yaml",
            ":(glob)**/pnpm-workspace.yaml",
        ],
    )
    .await
    .map_err(|_| io::ErrorKind::Other)?;
    let mut projects = HashSet::from([checkout.to_string()]);
    for path in tracked.split(|b| *b == 0).filter(|p| !p.is_empty()) {
        let path = std::str::from_utf8(path).map_err(|_| ErrorKind::InvalidData)?;
        if let Some((folder, _)) = path.rsplit_once('/') {
            projects.insert(crate::paths::join(checkout, folder));
        }
    }
    Ok(projects)
}

fn check(
    store: &Path,
    roots: impl Iterator<Item = String>,
    unavailable: &[String],
    stop: &Cancel,
) -> io::Result<Option<String>> {
    let links = store.join("links");
    if !links.try_exists()? {
        return Ok(None);
    }
    let registered = registered(store)?;
    for missing in unavailable {
        if registered.iter().any(|root| root.starts_with(missing)) {
            return Ok(Some(format!(
                "Reconnect the drive for {missing}, then scan again."
            )));
        }
    }
    for root in roots {
        if stop.is_cancelled() {
            return Err(ErrorKind::Interrupted.into());
        }
        let modules = Path::new(&root).join("node_modules");
        if !modules.try_exists()? {
            continue;
        }
        let project = fs::canonicalize(&root)?;
        if !registered.contains(&project)
            && uses_links(&modules, &links, true)?
            && !workspace_includes(&registered, &project)
        {
            return Ok(Some(format!(
                "Run pnpm install in {root} to register it with this store, then scan again."
            )));
        }
    }
    Ok(None)
}

async fn inspect(store: &Path, scanner: &Scanner, stop: &Cancel) -> io::Result<Option<String>> {
    if !store.join("links").try_exists()? {
        return Ok(None);
    }
    scanner.discovered().await;
    let (checkouts, unavailable) = scanner.package_cache_checkouts().await;
    let mut roots = HashSet::new();
    for checkout in checkouts {
        let Ok(projects) = candidates(&checkout).await else {
            return Ok(Some(format!(
                "Git couldn't list files in {checkout}. Check the repo, then scan again."
            )));
        };
        roots.extend(projects);
    }
    let store = store.to_owned();
    let stop = stop.clone();
    tokio::task::spawn_blocking(move || check(&store, roots.into_iter(), &unavailable, &stop))
        .await?
}

pub(super) async fn blocked(store: &Path, scanner: &Scanner, stop: &Cancel) -> Option<String> {
    match stop.unless_cancelled(inspect(store, scanner, stop)).await {
        Some(Ok(result)) => result,
        _ => {
            Some("Check that FleetFrog can read the pnpm store and repos, then scan again.".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;
    use std::os::unix::fs::symlink;

    #[test]
    fn protects_unregistered_checkouts_even_when_the_original_is_still_registered() {
        let home = Sandbox::new();
        let store = PathBuf::from(home.path("v11"));
        let links = store.join("links");
        fs::create_dir_all(links.join("node")).unwrap();
        fs::create_dir(store.join("projects")).unwrap();
        symlink(home.path("gone"), store.join("projects/stale")).unwrap();
        fs::create_dir(home.path("original")).unwrap();
        symlink(home.path("original"), store.join("projects/original")).unwrap();
        for (i, name) in [
            "pkg",
            "@org/pkg",
            ".bin/node",
            ".pnpm-tools/node",
            ".modules.yaml",
        ]
        .iter()
        .enumerate()
        {
            let root = home.path(&format!("copy{i}"));
            let file = Path::new(&root).join("node_modules").join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            if *name == ".modules.yaml" {
                fs::write(file, r#"{"virtualStoreDir":"../../v11/links"}"#).unwrap();
            } else {
                symlink(links.join("node"), file).unwrap();
            }
            let blocked = || {
                check(
                    &store,
                    [home.path("gone"), home.path("original"), root.clone()].into_iter(),
                    &[],
                    &Cancel::new(),
                )
                .unwrap()
            };
            assert!(blocked().unwrap().contains(&root));
            symlink(
                format!("../../copy{i}"),
                store.join(format!("projects/current{i}")),
            )
            .unwrap();
            assert_eq!(blocked(), None);
        }
    }

    #[tokio::test]
    async fn a_registered_workspace_covers_its_members_but_not_a_separate_nested_install() {
        use crate::test_support::git;
        let home = Sandbox::new();
        let store = PathBuf::from(home.path("v11"));
        let repo = home.path("basket");
        let member = home.path("basket/packages/fruit");
        let nested = home.path("basket/other");
        fs::create_dir_all(store.join("projects")).unwrap();
        fs::create_dir(store.join("links")).unwrap();
        fs::create_dir_all(home.path("basket/node_modules")).unwrap();
        symlink(&repo, store.join("projects/main")).unwrap();
        for project in [&member, &nested] {
            let modules = Path::new(project).join("node_modules");
            fs::create_dir_all(&modules).unwrap();
            symlink(store.join("links"), modules.join("fruit")).unwrap();
            fs::write(Path::new(project).join("package.json"), "{}").unwrap();
        }
        git(&repo, &["init", "-q"]).await;
        git(
            &repo,
            &["add", "packages/fruit/package.json", "other/package.json"],
        )
        .await;
        fs::write(
            home.path("basket/node_modules/.pnpm-workspace-state-v1.json"),
            serde_json::json!({"projects":{&member:{}}}).to_string(),
        )
        .unwrap();
        let projects = candidates(&repo).await.unwrap();
        let blocked = |away: &[String]| {
            check(&store, projects.iter().cloned(), away, &Cancel::new()).unwrap()
        };
        assert!(blocked(&[]).unwrap().contains(&nested));
        symlink(&nested, store.join("projects/nested")).unwrap();
        assert_eq!(blocked(&[]), None);
        fs::rename(&repo, home.path("moved")).unwrap();
        assert!(blocked(&[repo]).unwrap().contains("Reconnect"));
    }
}
