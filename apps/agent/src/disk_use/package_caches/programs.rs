use std::fs::{self, File};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use tokio::process::Command;

use super::Tool;
use crate::cancel::Cancel;
use crate::installed_programs::{PATIENCE, run};
use crate::paths;

#[derive(Debug, PartialEq, Eq, Hash)]
pub(super) struct Program {
    pub tool: Tool,
    pub binary: PathBuf,
    pub version: String,
    pub home: PathBuf,
    pub root: PathBuf,
    pub others: Vec<PathBuf>,
    pub(super) identity: (u64, u64, i64, i64),
}

fn native(file: &Path) -> Option<(u64, u64, i64, i64)> {
    if !file.is_absolute() || !file.is_file() {
        return None;
    }
    let mut binary = File::open(file).ok()?;
    let info = binary.metadata().ok()?;
    let mut magic = [0; 4];
    binary.read_exact(&mut magic).ok()?;
    if !matches!(
        &magic,
        b"\x7fELF" | b"\xcf\xfa\xed\xfe" | b"\xca\xfe\xba\xbe" | b"\xca\xfe\xba\xbf"
    ) || info.mode() & 0o002 != 0
        || !(info.uid() == 0 || info.uid() == unsafe { libc::geteuid() })
    {
        return None;
    }
    Some((info.dev(), info.ino(), info.ctime(), info.ctime_nsec()))
}

fn pnpm_binary(folder: &Path) -> Option<PathBuf> {
    let shim = folder.join("bin/pnpm");
    if !shim.exists() {
        return [
            folder.join("pnpm"),
            "/opt/homebrew/bin/pnpm".into(),
            "/usr/local/bin/pnpm".into(),
            "/usr/bin/pnpm".into(),
        ]
        .into_iter()
        .find(|path| path.is_file())?
        .canonicalize()
        .ok();
    }
    if native(&shim).is_some() {
        return shim.canonicalize().ok();
    }
    if !shim.is_file() || shim.metadata().ok()?.len() > 16_384 {
        return None;
    }
    let script = fs::read_to_string(shim).ok()?;
    let target = Path::new(script.lines().last()?.strip_prefix("# cmd-shim-target=")?)
        .canonicalize()
        .ok()?;
    (target.starts_with(folder.join("global")) && target.ends_with("node_modules/pnpm/pnpm"))
        .then_some(target)
}

fn command(binary: &Path, home: &Path) -> Command {
    let mut command = Command::new(binary);
    command
        .current_dir("/")
        .env_clear()
        .env("HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .env("GOTOOLCHAIN", "local")
        .env("GOWORK", "off")
        .env("GOTELEMETRY", "off")
        .env("PNPM_CONFIG_OFFLINE", "true")
        .env("PNPM_CONFIG_MANAGE_PACKAGE_MANAGER_VERSIONS", "false");
    for key in [
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "PNPM_HOME",
        "PNPM_CONFIG_STORE_DIR",
        "PNPM_CONFIG_CACHE_DIR",
        "PNPM_CONFIG_FROZEN_STORE",
        "GOCACHE",
        "GOCACHEPROG",
        "GOENV",
        "GOMODCACHE",
        "GOPATH",
    ] {
        if let Some(value) = paths::env(key).or_else(|| {
            key.starts_with("PNPM_CONFIG_")
                .then(|| paths::env(&key.to_lowercase()))
                .flatten()
        }) {
            command.env(key, value);
        }
    }
    command
}

async fn query(binary: &Path, home: &Path, args: &[&str], stop: &Cancel) -> Option<String> {
    let out = run(command(binary, home).args(args), PATIENCE, stop)
        .await
        .ok()?;
    let text = String::from_utf8(out.stdout).ok()?;
    let line = text.trim_end_matches('\n');
    (out.status.success() && !line.is_empty() && !line.chars().any(char::is_control))
        .then(|| line.to_owned())
}

fn location(key: &str, fallback: PathBuf) -> PathBuf {
    paths::env(key).map_or(fallback, PathBuf::from)
}

pub(super) async fn resolve(tool: Tool, stop: &Cancel) -> Option<Program> {
    let home = PathBuf::from(paths::home()).canonicalize().ok()?;
    let mac = cfg!(target_os = "macos");
    let data = location(
        "XDG_DATA_HOME",
        home.join(if mac { "Library" } else { ".local/share" }),
    );
    let pnpm = location("PNPM_HOME", data.join("pnpm"));
    let binary = match tool {
        Tool::Pnpm => pnpm_binary(&pnpm)?,
        Tool::Go => [
            "/opt/homebrew/bin/go",
            "/usr/local/go/bin/go",
            "/usr/local/bin/go",
            "/usr/bin/go",
        ]
        .iter()
        .map(Path::new)
        .find(|path| path.is_file())?
        .canonicalize()
        .ok()?,
    };
    if binary
        .ancestors()
        .skip(1)
        .take_while(|folder| *folder != home && *folder != Path::new("/opt/homebrew"))
        .any(|folder| folder.join(".git").exists())
    {
        return None;
    }
    let identity = native(&binary)?;
    let get = async |args: &[&str]| query(&binary, &home, args, stop).await;
    let (version, root, others) = match tool {
        Tool::Pnpm => {
            let version = get(&["--version"]).await?;
            if !matches!(version.as_str(), "12.29.0" | "12.30.1") {
                return None;
            }
            if !matches!(
                get(&["config", "get", "frozenStore"]).await?.as_str(),
                "undefined" | "false"
            ) {
                return None;
            }
            let mut store = PathBuf::from(get(&["store", "path"]).await?);
            if store == Path::new("/node_modules/.pnpm-store/v11")
                && get(&["config", "get", "storeDir"]).await? == "undefined"
            {
                store = pnpm.join("store/v11");
            }
            if !store.ends_with("v11") {
                return None;
            }
            let cache = match get(&["config", "get", "cacheDir"]).await?.as_str() {
                "undefined" => location(
                    "XDG_CACHE_HOME",
                    home.join(if mac { "Library/Caches" } else { ".cache" }),
                )
                .join("pnpm"),
                path => PathBuf::from(path),
            };
            if !cache.ends_with("pnpm") || !pnpm.ends_with("pnpm") {
                return None;
            }
            (
                version,
                store,
                vec![cache, pnpm.join("package-manager-store")],
            )
        }
        Tool::Go => {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "UPPERCASE")]
            struct Settings {
                goversion: String,
                gocache: PathBuf,
                gocacheprog: String,
                gomodcache: PathBuf,
            }
            let out = run(
                command(&binary, &home).args([
                    "env",
                    "-json",
                    "GOVERSION",
                    "GOCACHE",
                    "GOCACHEPROG",
                    "GOMODCACHE",
                ]),
                PATIENCE,
                stop,
            )
            .await
            .ok()?;
            let settings: Settings = serde_json::from_slice(&out.stdout).ok()?;
            let cache = settings.gocache;
            if !out.status.success()
                || !settings.goversion.starts_with("go1.")
                || !settings.gocacheprog.is_empty()
                || settings.gomodcache.starts_with(&cache)
                || cache.starts_with(settings.gomodcache)
            {
                return None;
            }
            (settings.goversion, cache, vec![])
        }
    };
    if !std::iter::once(&root)
        .chain(&others)
        .all(|path| crate::disks::local_cache(path))
    {
        return None;
    }
    Some(Program {
        tool,
        binary,
        identity,
        home,
        version,
        root,
        others,
    })
}

impl Program {
    pub fn cleanup(&self) -> Command {
        let mut cmd = command(&self.binary, &self.home);
        match self.tool {
            Tool::Pnpm => {
                cmd.env("PNPM_HOME", self.others[1].parent().unwrap())
                    .env("PNPM_CONFIG_CACHE_DIR", &self.others[0])
                    .args(["store", "prune", "--store-dir"])
                    .arg(self.root.parent().unwrap());
            }
            Tool::Go => {
                cmd.env("GOENV", "off")
                    .env("GOCACHE", &self.root)
                    .args(["clean", "-cache"]);
            }
        }
        cmd
    }
}

fn uses(tool: Tool, line: &str) -> bool {
    let mut words = line
        .split_whitespace()
        .filter_map(|word| Path::new(word).file_name()?.to_str());
    let name = words.next().unwrap_or_default();
    match tool {
        Tool::Pnpm => {
            matches!(name, "pn" | "pnx" | "pnpx" | "pnpm")
                || name.starts_with("pnpm-")
                || (name == "node"
                    && words.any(|arg| matches!(arg, "pnpm" | "pnpm.cjs" | "pnpm.js" | "pnpm.mjs")))
        }
        Tool::Go => {
            matches!(name, "go" | "compile" | "link" | "gofmt" | "cgo") || name.starts_with("go1.")
        }
    }
}

pub(super) async fn idle(tool: Tool) -> bool {
    let user = unsafe { libc::geteuid() }.to_string();
    let flags = if cfg!(target_os = "macos") {
        "-wwx"
    } else {
        "-ww"
    };
    crate::process::run_tool("/bin/ps", "/", &[flags, "-U", &user, "-o", "args="])
        .await
        .is_ok_and(|output| !output.is_empty() && !output.lines().any(|line| uses(tool, line)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    #[test]
    fn detects_installers_and_compilers_without_matching_other_arguments() {
        assert!(uses(
            Tool::Pnpm,
            "/Users/alex/Library/pnpm/bin/pnpm install"
        ));
        assert!(uses(
            Tool::Pnpm,
            "node /usr/lib/node_modules/pnpm/bin/pnpm.cjs i"
        ));
        for line in [
            "pn install",
            "pnx tool",
            "pnpx tool",
            "node /usr/lib/pnpm.mjs install",
        ] {
            assert!(uses(Tool::Pnpm, line));
        }
        assert!(!uses(Tool::Pnpm, "vim pnpm"));
        assert!(uses(Tool::Go, "/usr/local/go/bin/go test ./..."));
        assert!(uses(
            Tool::Go,
            "/usr/lib/go/pkg/tool/linux_amd64/compile -o out"
        ));
        assert!(!uses(Tool::Go, "/usr/bin/gopls"));
    }

    #[test]
    fn never_runs_a_shell_script_or_follows_a_shim_outside_pnpm() {
        let sandbox = Sandbox::new();
        let home = PathBuf::from(sandbox.path(""));
        fs::create_dir_all(home.join("bin")).unwrap();
        let shim = home.join("bin/pnpm");
        fs::write(&shim, "#!/bin/sh\n# cmd-shim-target=/bin/sh\n").unwrap();
        assert_eq!(pnpm_binary(&home), None);
        assert!(native(&shim).is_none());
    }
}
