use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Output, Stdio};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;

use crate::cancel::Cancel;
use crate::paths;
use crate::process::{ToolProcesses, signal_group};

const OUTPUT_LIMIT: u64 = 1024 * 1024;
const LONGEST_VERSION: usize = 64;

const FOLDERS_IN_HOME: [&str; 13] = [
    ".bun/bin",
    ".npm-global/bin",
    ".local/share/pnpm/bin",
    ".local/share/pnpm",
    "Library/pnpm/bin",
    "Library/pnpm",
    ".opencode/bin",
    ".kimi-code/bin",
    ".pi/agent/bin",
    ".grok/bin",
    ".volta/bin",
    ".local/share/mise/shims",
    ".asdf/shims",
];

const SHARED_FOLDERS: [&str; 4] = [
    "/opt/homebrew/bin",
    "/home/linuxbrew/.linuxbrew/bin",
    "/usr/local/bin",
    "/usr/bin",
];

#[cfg(target_os = "macos")]
pub fn app_path(path: Option<&OsStr>, home: &Path) -> std::ffi::OsString {
    let mut folders: Vec<_> = path
        .map(std::env::split_paths)
        .into_iter()
        .flatten()
        .collect();
    for folder in [home.join(".local/bin"), home.join(".orbstack/bin")]
        .into_iter()
        .chain(SHARED_FOLDERS.map(PathBuf::from))
    {
        if !folders.contains(&folder) && !folder.as_os_str().as_encoded_bytes().contains(&b':') {
            folders.push(folder);
        }
    }
    std::env::join_paths(folders).expect("search folders contain no colons")
}

#[derive(Clone, Copy)]
pub struct Patience {
    pub answer: Duration,
    pub exit: Duration,
}

pub const PATIENCE: Patience = Patience {
    answer: Duration::from_secs(30),
    exit: Duration::from_secs(5),
};

fn command_folders(path: Option<&OsStr>, home: &Path) -> Vec<PathBuf> {
    path.map(std::env::split_paths)
        .into_iter()
        .flatten()
        .filter(|directory| directory.is_absolute())
        .chain([home.join(".local/bin")])
        .collect()
}

fn folders_with_programs(path: Option<&OsStr>, home: &Path) -> Vec<PathBuf> {
    let mut folders = command_folders(path, home);

    folders.extend(FOLDERS_IN_HOME.map(|folder| home.join(folder)));
    folders.extend(SHARED_FOLDERS.map(PathBuf::from));
    folders
}

pub fn program_folders() -> Vec<PathBuf> {
    folders_with_programs(
        std::env::var_os("PATH").as_deref(),
        Path::new(&paths::home()),
    )
}

pub fn find_in(folders: &[PathBuf], name: &str) -> Option<PathBuf> {
    folders
        .iter()
        .map(|folder| folder.join(name))
        .find(|program| program.is_file())
}

pub fn find_installed(name: &str) -> Option<PathBuf> {
    let folders = command_folders(
        std::env::var_os("PATH").as_deref(),
        Path::new(&paths::home()),
    );

    find_in(&folders, name)
}

pub fn is_version(text: &str) -> bool {
    text.len() <= LONGEST_VERSION
        && text.starts_with(|first: char| first.is_ascii_digit())
        && text.contains('.')
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".+-".contains(&byte))
}

struct VersionHome(PathBuf);

impl Drop for VersionHome {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_dir_all(&self.0) {
            crate::log::warning(&format!("Could not delete {}", self.0.display()), error);
        }
    }
}

pub async fn version_output(
    program: &Path,
    path: &OsStr,
    patience: Patience,
    stop: &Cancel,
) -> Option<Vec<u8>> {
    let home = std::env::temp_dir().join(format!("fleetfrog-{}", crate::random_suffix()));

    std::fs::create_dir(&home).ok()?;
    let home = VersionHome(home);

    let mut command = Command::new(program);
    command
        .arg("--version")
        .env_clear()
        .env("HOME", &home.0)
        .env("TMPDIR", &home.0)
        .env("PATH", path)
        .env("LC_ALL", "C")
        .current_dir(&home.0);
    if program.file_name() == Some(OsStr::new("pnpm")) {
        let cache = std::env::var_os("COREPACK_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                std::env::var_os("XDG_CACHE_HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from(paths::home()).join(".cache"))
                    .join("node/corepack")
            });
        let corepack = home.0.join("corepack");
        std::fs::create_dir_all(corepack.join("v1")).ok()?;
        for entry in ["lastKnownGood.json", "v1/pnpm"] {
            std::os::unix::fs::symlink(cache.join(entry), corepack.join(entry)).ok()?;
        }
        command
            .env("COREPACK_HOME", corepack)
            .env("COREPACK_ENABLE_NETWORK", "0")
            .env("COREPACK_DEFAULT_TO_LATEST", "0")
            .env("npm_config_offline", "true");
    }
    let output = run(&mut command, patience, stop).await.ok()?;

    output.status.success().then_some(output.stdout)
}

async fn read_output(mut pipe: impl AsyncRead + Unpin) -> io::Result<Vec<u8>> {
    let mut output = Vec::new();

    (&mut pipe)
        .take(OUTPUT_LIMIT + 1)
        .read_to_end(&mut output)
        .await?;
    tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await?;

    Ok(output)
}

fn within_limit(output: Output) -> io::Result<Output> {
    if output.stdout.len().max(output.stderr.len()) as u64 > OUTPUT_LIMIT {
        return Err(io::ErrorKind::FileTooLarge.into());
    }

    Ok(output)
}

pub async fn run(command: &mut Command, patience: Patience, stop: &Cancel) -> io::Result<Output> {
    if stop.is_cancelled() {
        return Err(io::ErrorKind::Interrupted.into());
    }

    let processes = ToolProcesses::start(command.stdin(Stdio::null()))?;
    let leader = processes.leader();
    let finishing = processes.finish(read_output, read_output);

    tokio::pin!(finishing);

    let stopped = tokio::select! {
        biased;
        finished = &mut finishing => return finished.and_then(within_limit),
        () = stop.cancelled() => io::ErrorKind::Interrupted,
        () = tokio::time::sleep(patience.answer) => io::ErrorKind::TimedOut,
    };

    if let Some(leader) = leader {
        signal_group(leader, libc::SIGTERM);
    }

    let _ = tokio::time::timeout(patience.exit, finishing).await;

    Err(stopped.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    #[cfg(target_os = "macos")]
    #[test]
    fn the_app_keeps_the_original_search_order_and_adds_missing_tools_once() {
        let home = Path::new("/Users/finch");
        let path = app_path(
            Some(OsStr::new(
                "/custom:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
            )),
            home,
        );
        assert!(
            path.to_str()
                .unwrap()
                .starts_with("/custom:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:")
        );
        assert!(std::env::split_paths(&path).any(|p| p == Path::new("/opt/homebrew/bin")));
        assert_eq!(app_path(Some(&path), home), path);
    }

    #[test]
    fn a_program_on_the_path_comes_before_one_in_a_usual_folder() {
        let home = Sandbox::new();
        let folder = PathBuf::from(home.path(""));
        let write = |place: &str| {
            let program = folder.join(place).join("orchard");

            std::fs::create_dir_all(program.parent().unwrap()).unwrap();
            std::fs::write(&program, "").unwrap();
            program
        };
        let path = std::env::join_paths([Path::new("relative"), &folder.join("tools")]).unwrap();
        let find = |path: Option<&OsStr>| find_in(&folders_with_programs(path, &folder), "orchard");

        assert_eq!(find(Some(&path)), None);

        let usual = write(".bun/bin");
        assert_eq!(find(Some(&path)), Some(usual.clone()));

        let on_the_path = write("tools");
        assert_eq!(find(Some(&path)), Some(on_the_path));
        assert_eq!(find(None), Some(usual));
    }
}
