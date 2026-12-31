use std::fs::{self, File};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use tokio::process::Command;

use super::Tool;
use crate::cancel::Cancel;
use crate::installed_programs::{PATIENCE, run};
use crate::paths;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) struct Program {
    pub tool: Tool,
    pub binary: PathBuf,
    pub version: String,
    pub home: PathBuf,
    pub root: PathBuf,
    pub others: Vec<PathBuf>,
    pub global_dir: Option<PathBuf>,
    pub(super) identity: (u64, u64),
}

fn native(file: &Path) -> Option<(u64, u64)> {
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
    Some((info.dev(), info.ino()))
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
        "PNPM_CONFIG_GLOBAL_DIR",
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

fn global_dir(pnpm: &Path, configured: &str) -> Option<PathBuf> {
    let global = match configured {
        "undefined" => pnpm.join("global"),
        path => PathBuf::from(path),
    };
    if !global.is_absolute() || global.file_name().is_none() {
        return None;
    }
    Some(global)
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
    let (version, root, others, global_dir) = match tool {
        Tool::Pnpm => {
            let version = get(&["--version"]).await?;
            if !matches!(
                get(&["config", "get", "frozenStore"]).await?.as_str(),
                "undefined" | "false"
            ) {
                return None;
            }
            let mut store = PathBuf::from(get(&["store", "path"]).await?);
            if store.parent() == Some(Path::new("/node_modules/.pnpm-store"))
                && get(&["config", "get", "storeDir"]).await? == "undefined"
            {
                store = pnpm.join("store").join(store.file_name()?);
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
            let global = global_dir(&pnpm, &get(&["config", "get", "globalDir"]).await?)?;
            let managers = global.with_file_name("package-manager-store");
            (version, store, vec![cache, managers], Some(global))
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
            (settings.goversion, cache, vec![], None)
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
        global_dir,
    })
}

impl Program {
    pub fn blocked(&self) -> Option<String> {
        if self.tool != Tool::Pnpm {
            return None;
        }
        let supported = self
            .version
            .strip_prefix("12.")
            .and_then(|version| version.split_once('.'))
            .is_some_and(|(minor, patch)| {
                minor.parse::<u32>().is_ok_and(|n| n >= 29) && patch.parse::<u32>().is_ok()
            });
        if !supported {
            return Some("Use pnpm 12.29.0 or later in the 12.x series, then scan again.".into());
        }
        (!self.root.ends_with("v11")).then(|| "FleetFrog can only prune v11 stores.".into())
    }

    pub fn cleanup(&self) -> Command {
        let mut cmd = command(&self.binary, &self.home);
        match self.tool {
            Tool::Pnpm => {
                cmd.env(
                    "PNPM_CONFIG_GLOBAL_DIR",
                    self.global_dir.as_ref().expect("pnpm global directory"),
                )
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
    fn basename(word: &str) -> &str {
        word.rsplit('/').next().unwrap_or_default()
    }
    let mut words = line.split_whitespace();
    let mut name = basename(words.next().unwrap_or_default());
    if tool == Tool::Pnpm && name == "node" {
        name = basename(words.find(|arg| !arg.starts_with('-')).unwrap_or_default());
    }
    match tool {
        Tool::Pnpm if matches!(name, "pnpx" | "pnx" | "pnpx.cjs") => return true,
        Tool::Pnpm
            if matches!(name, "pnpm" | "pn" | "pnpm.cjs" | "pnpm.mjs" | "pnpm.js")
                || name.starts_with("pnpm-") => {}
        Tool::Go if matches!(name, "compile" | "link" | "cgo") => return true,
        Tool::Go if name == "go" || name.starts_with("go1.") => {}
        _ => return false,
    }
    while let Some(arg) = words.next() {
        match arg {
            "--filter"
            | "--filter-prod"
            | "-F"
            | "--dir"
            | "-C"
            | "--store-dir"
            | "--cache-dir"
            | "--state-dir"
            | "--env-file"
            | "--npmrc-auth-file"
            | "--userconfig"
            | "--workspace-packages"
            | "--https-proxy"
            | "--http-proxy"
            | "--no-proxy"
            | "--test-pattern"
            | "--changed-files-ignore-pattern"
            | "--config-dir"
            | "--reporter"
            | "--loglevel"
            | "--workspace-concurrency"
            | "--registry"
            | "--use-node-version" => {
                words.next();
            }
            flag if flag.starts_with('-') => {}
            "recursive" | "multi" | "m" | "pm" if tool == Tool::Pnpm => {}
            "with" if tool == Tool::Pnpm => {
                words.next();
            }
            command if tool == Tool::Go => {
                return matches!(command, "build" | "test" | "install")
                    || (command == "clean" && words.any(|arg| arg == "-cache"));
            }
            command => return changes_store(command, words.find(|word| !word.starts_with('-'))),
        }
    }
    false
}

fn changes_store(command: &str, subcommand: Option<&str>) -> bool {
    matches!(
        (command, subcommand),
        ("store", Some("prune" | "add"))
            | ("runtime" | "rt", Some("set" | "unset"))
            | ("env", Some("use" | "remove"))
            | ("permissions", Some("approve"))
    ) || matches!(
        command,
        "create" | "pipeline" | "self-update" | "approve" | "approve-builds"
    ) || matches!(command, "patch" | "patch-remove" | "patch-commit")
        || matches!(command, "install" | "i" | "add" | "install-test" | "it")
        || matches!(command, "ci" | "clean-install" | "ic" | "install-clean")
        || matches!(
            command,
            "update" | "up" | "upgrade" | "remove" | "rm" | "uninstall" | "un" | "uni"
        )
        || matches!(
            command,
            "dlx" | "fetch" | "import" | "rebuild" | "rb" | "deploy"
        )
        || matches!(
            command,
            "dedupe" | "prune" | "link" | "ln" | "unlink" | "dislink"
        )
}

pub(super) fn idle(tool: Tool, processes: &str) -> bool {
    !processes.is_empty() && !processes.lines().any(|line| uses(tool, line))
}

pub(super) async fn processes() -> String {
    let user = unsafe { libc::geteuid() }.to_string();
    let flags = if cfg!(target_os = "macos") {
        "-wwx"
    } else {
        "-ww"
    };
    crate::process::run_tool("/bin/ps", "/", &[flags, "-U", &user, "-o", "args="])
        .await
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    #[test]
    fn pnpm_uses_the_configured_global_directory_or_defaults_to_its_home() {
        let home = Path::new("/home/maple/pnpm");
        assert_eq!(global_dir(home, "undefined").unwrap(), home.join("global"));
        assert_eq!(
            global_dir(home, "/home/maple/alt/custom").unwrap(),
            Path::new("/home/maple/alt/custom")
        );
        assert!(global_dir(home, "relative").is_none());
    }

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
            "pnpm --filter x install",
            "pnpm -r --dir /tmp/app up",
            "pnpm --filter=project rm",
            "pnpm recursive --filter app uni",
            "pnpm multi install",
            "pnpm clean-install",
            "pnpm --dir app ln",
            "pnpm ic",
            "pnpm dislink",
            "pnpm store prune",
            "pnpm add item",
            "pnpm fetch",
            "pnpm create basket",
            "pnpm runtime set node 26",
            "pnpm rt set node 26",
            "pnpm env use -g 26",
            "pnpm patch-remove basket",
            "pnpm with current install",
            "pnpm pm install",
            "pnpm pipeline build",
            "pnpm permissions approve",
            "pnpm --cache-dir /x install",
            "pnpm --state-dir /x install",
            "pnpm --env-file .env --userconfig .npmrc install",
            "pnpm dlx package",
            "pnpm import",
            "pnpm rb",
            "pnpm deploy out",
            "pnx tool",
            "pnpx tool",
            "node /usr/lib/pnpm.mjs install",
        ] {
            assert!(uses(Tool::Pnpm, line), "{line}");
        }
        for line in [
            "vim pnpm",
            "pnpm exec node",
            "pnpm dev",
            "pnpm a",
            "pnpm recursive exec node",
            "pnpm run install",
            "pnpm --filter install exec node",
            "node /lib/pnpm.cjs exec node install",
            "pnpm store path",
            "pnpm with current exec node",
            "pnpm pm --cache-dir /x dev",
            "pnpm env list",
            "pnpm permissions list",
        ] {
            assert!(!uses(Tool::Pnpm, line), "{line}");
        }
        for line in [
            "go run server.go",
            "go env",
            "go fmt",
            "gofmt file.go",
            "go1.26 run ./server",
        ] {
            assert!(!uses(Tool::Go, line), "{line}");
        }
        for line in [
            "go build",
            "go install",
            "go -C dir test",
            "go1.26 build",
            "link -o file",
        ] {
            assert!(uses(Tool::Go, line), "{line}");
        }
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
