use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::installed_programs::{find_in, is_version};
use crate::protocol::HistoryTool;

const LARGEST_LAUNCHER_SCRIPT: u64 = 64 * 1024;
const LARGEST_VERSION_FILE: u64 = 1024 * 1024;
const DEEPEST_PACKAGE_ENTRY: usize = 4;
const PNPM_TARGET: &str = "# cmd-shim-target=";
const ZCODE_COMMAND: &str = "exec node \"";
const ZCODE_APP: &str = "Applications/ZCode.app/Contents";
const GROK_NPM_LAUNCHER: &str = "@xai-official/grok/bin/grok";
const APP_INFORMATION: &str = "Info.plist";
const APP_VERSION: &str = "<key>CFBundleShortVersionString</key>";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Program {
    pub path: PathBuf,
    device: u64,
    inode: u64,
    size: u64,
    modified: (i64, i64),
}

impl Program {
    pub fn at(path: &Path) -> Option<Program> {
        let metadata = fs::metadata(path).ok()?;

        Some(Program {
            path: path.to_path_buf(),
            device: metadata.dev(),
            inode: metadata.ino(),
            size: metadata.len(),
            modified: (metadata.mtime(), metadata.mtime_nsec()),
        })
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Found {
    Nothing,
    Version(String),
    Answers(Program),
    Unversioned,
}

struct Distribution {
    launcher: &'static str,
    npm: &'static [&'static str],
    homebrew: &'static [&'static str],
    answers_as: &'static [&'static str],
}

fn distribution(tool: HistoryTool) -> Distribution {
    let (launcher, npm, homebrew, answers_as): (_, &[_], &[_], &[_]) = match tool {
        HistoryTool::Codex => ("codex", &["@openai/codex"], &["codex"], &[]),
        HistoryTool::ClaudeCode => (
            "claude",
            &["@anthropic-ai/claude-code"],
            &["claude-code", "claude-code@latest"],
            &["claude"],
        ),
        HistoryTool::Deepseek => ("dsh", &["@deepseek-ai/dsh"], &[], &[]),
        HistoryTool::GrokBuild => (
            "grok",
            &[],
            &[],
            &[
                "grok",
                "grok-native",
                "agent-host",
                "grok-linux-x86_64",
                "grok-linux-aarch64",
                "grok-macos-x86_64",
                "grok-macos-aarch64",
            ],
        ),
        HistoryTool::Pi => (
            "pi",
            &[
                "@earendil-works/pi-coding-agent",
                "@mariozechner/pi-coding-agent",
            ],
            &["pi-coding-agent"],
            &[],
        ),
        HistoryTool::Opencode => (
            "opencode",
            &["opencode-ai", "@opencode/cli"],
            &["opencode", "opencode-v2"],
            &["opencode"],
        ),
        HistoryTool::KimiCode => ("kimi", &["@moonshot-ai/kimi-code"], &[], &[]),
        HistoryTool::Antigravity => ("agy", &[], &["antigravity-cli"], &["agy", "antigravity"]),
        HistoryTool::Zcode => ("zcode", &["zcode-runtime"], &[], &[]),
    };

    Distribution {
        launcher,
        npm,
        homebrew,
        answers_as,
    }
}

fn read_text(path: &Path, largest: u64) -> Option<String> {
    let file = File::open(path).ok()?;

    if file.metadata().ok()?.len() > largest {
        return None;
    }

    let mut text = String::new();

    file.take(largest).read_to_string(&mut text).ok()?;
    Some(text)
}

fn behind_script(script: &Path) -> Option<PathBuf> {
    let text = read_text(script, LARGEST_LAUNCHER_SCRIPT)?;
    let target = text
        .lines()
        .find_map(|line| line.strip_prefix(PNPM_TARGET))
        .or_else(|| {
            text.lines()
                .find_map(|line| line.strip_prefix(ZCODE_COMMAND)?.split('"').next())
        })?;

    fs::canonicalize(script.parent()?.join(target)).ok()
}

fn behind_grok_npm_launcher(launcher: &Path, grok_home: &Path) -> Option<PathBuf> {
    if !launcher.ends_with(GROK_NPM_LAUNCHER) {
        return None;
    }

    [
        launcher.with_file_name("grok-native"),
        grok_home.join("bin/grok"),
    ]
    .iter()
    .find_map(|program| fs::canonicalize(program).ok())
}

fn package_version(entry: &Path, names: &[&str]) -> Option<String> {
    #[derive(Deserialize)]
    struct Package {
        name: String,
        version: String,
    }

    entry
        .ancestors()
        .skip(1)
        .take(DEEPEST_PACKAGE_ENTRY)
        .filter_map(|folder| read_text(&folder.join("package.json"), LARGEST_VERSION_FILE))
        .filter_map(|text| serde_json::from_str::<Package>(&text).ok())
        .find(|package| names.contains(&package.name.as_str()))
        .map(|package| package.version)
}

fn homebrew_version(entry: &Path, names: &[&str]) -> Option<String> {
    let folders: Vec<&str> = entry.iter().filter_map(OsStr::to_str).collect();

    folders.windows(3).find_map(|folders| match folders {
        ["Caskroom", name, version] if names.contains(name) => {
            version.split(',').next().map(String::from)
        }
        ["Cellar", name, version] if names.contains(name) => {
            version.split('_').next().map(String::from)
        }
        _ => None,
    })
}

fn before_platform<'a>(text: &'a str, platforms: &[&str]) -> Option<&'a str> {
    platforms
        .iter()
        .find_map(|platform| text.split_once(platform))
        .map(|(version, _)| version)
}

fn installer_version(tool: HistoryTool, entry: &Path) -> Option<String> {
    let name = entry.file_name()?.to_str()?;

    match tool {
        HistoryTool::ClaudeCode => entry
            .parent()?
            .ends_with("claude/versions")
            .then(|| name.to_string()),
        HistoryTool::Codex => entry
            .ancestors()
            .find(|folder| {
                folder
                    .parent()
                    .is_some_and(|parent| parent.ends_with("packages/standalone/releases"))
            })
            .and_then(|release| release.file_name()?.to_str())
            .and_then(|release| before_platform(release, &["-x86_64", "-aarch64"]))
            .map(String::from),
        HistoryTool::Pi => read_text(
            &entry.parent()?.parent()?.join("install/current-version"),
            LARGEST_VERSION_FILE,
        )
        .map(|version| version.trim().trim_start_matches('v').to_string()),
        HistoryTool::Deepseek => app_version(
            &entry
                .ancestors()
                .find(|folder| folder.ends_with("Contents"))?
                .join(APP_INFORMATION),
        ),
        _ => None,
    }
}

fn is_native(program: &Path) -> bool {
    let mut start = [0; 4];

    File::open(program)
        .and_then(|mut file| file.read_exact(&mut start))
        .is_ok_and(|()| {
            matches!(
                start,
                [0x7f, b'E', b'L', b'F'] | [0xcf, 0xfa, 0xed, 0xfe] | [0xca, 0xfe, 0xba, 0xbe]
            )
        })
}

fn without_version(file: &str) -> &str {
    file.match_indices('-')
        .find(|(dash, _)| file[dash + 1..].starts_with(|next: char| next.is_ascii_digit()))
        .map_or(file, |(dash, _)| &file[..dash])
}

pub(super) fn is_agent_executable(path: &Path) -> bool {
    let Some(file) = path.file_name().and_then(OsStr::to_str) else {
        return false;
    };
    let name = without_version(file);
    if name == "agent-host" {
        return file != name
            && path
                .parent()
                .is_some_and(|dir| dir.ends_with(".grok/downloads"));
    }
    HistoryTool::ALL.iter().any(|&tool| {
        let program = distribution(tool);
        name == program.launcher || program.answers_as.contains(&name)
    }) || (path
        .parent()
        .is_some_and(|dir| dir.ends_with("claude/versions"))
        && is_version(file))
}

fn answering_program(entry: &Path, names: &[&str]) -> Option<Program> {
    let file = entry.file_name()?.to_str()?;

    if names.contains(&without_version(file)) && is_native(entry) {
        Program::at(entry)
    } else {
        None
    }
}

fn app_version(information: &Path) -> Option<String> {
    read_text(information, LARGEST_VERSION_FILE)?
        .split_once(APP_VERSION)?
        .1
        .split_once("<string>")?
        .1
        .split_once("</string>")
        .map(|(version, _)| version.trim().to_string())
}

fn find_zcode_app(home: &Path) -> Found {
    [home, Path::new("/")]
        .map(|folder| folder.join(ZCODE_APP).join(APP_INFORMATION))
        .into_iter()
        .find(|information| information.is_file())
        .map_or(Found::Nothing, |information| {
            versioned(app_version(&information)).unwrap_or(Found::Unversioned)
        })
}

fn versioned(version: Option<String>) -> Option<Found> {
    version
        .filter(|version| is_version(version))
        .map(Found::Version)
}

pub fn find(tool: HistoryTool, folders: &[PathBuf], home: &Path, grok_home: &Path) -> Found {
    let Distribution {
        launcher,
        npm,
        homebrew,
        answers_as,
    } = distribution(tool);
    let installed = find_in(folders, launcher).and_then(|launcher| fs::canonicalize(launcher).ok());

    let Some(resolved) = installed else {
        return match tool {
            HistoryTool::Zcode => find_zcode_app(home),
            _ => Found::Nothing,
        };
    };
    let entry = behind_script(&resolved).unwrap_or(resolved);
    let entry = behind_grok_npm_launcher(&entry, grok_home).unwrap_or(entry);

    versioned(package_version(&entry, npm))
        .or_else(|| versioned(homebrew_version(&entry, homebrew)))
        .or_else(|| versioned(installer_version(tool, &entry)))
        .or_else(|| answering_program(&entry, answers_as).map(Found::Answers))
        .unwrap_or(Found::Unversioned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Sandbox;

    const NATIVE: &[u8] = b"\x7fELF\x02\x01";

    struct Machine(Sandbox);

    impl Machine {
        fn new() -> Self {
            let machine = Self(Sandbox::new());

            fs::create_dir(machine.path("bin")).unwrap();
            machine
        }

        fn path(&self, place: &str) -> PathBuf {
            PathBuf::from(self.0.path(place))
        }

        fn write(&self, place: &str, contents: impl AsRef<[u8]>) {
            let path = self.path(place);

            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, contents).unwrap();
        }

        fn link(&self, launcher: &str, target: &str) {
            std::os::unix::fs::symlink(self.path(target), self.path("bin").join(launcher)).unwrap();
        }

        fn install(&self, launcher: &str, target: &str) {
            self.write(target, "#!/bin/sh\n");
            self.link(launcher, target);
        }

        fn find(&self, tool: HistoryTool) -> Found {
            find(
                tool,
                &[self.path("bin")],
                &self.path(""),
                &self.path(".grok"),
            )
        }

        fn version(&self, tool: HistoryTool) -> Option<String> {
            match self.find(tool) {
                Found::Version(version) => Some(version),
                _ => None,
            }
        }
    }

    fn package(name: &str, version: &str) -> String {
        serde_json::json!({"name": name, "version": version}).to_string()
    }

    #[test]
    fn reads_the_version_each_installer_leaves_behind() {
        for (tool, launcher, target, version) in [
            (
                HistoryTool::ClaudeCode,
                "claude",
                ".local/share/claude/versions/2.1.358",
                "2.1.358",
            ),
            (
                HistoryTool::ClaudeCode,
                "claude",
                "homebrew/Caskroom/claude-code@latest/2.1.358/claude",
                "2.1.358",
            ),
            (
                HistoryTool::Codex,
                "codex",
                ".codex/packages/standalone/releases/0.181.0-alpha.2-aarch64-apple-darwin/bin/codex",
                "0.181.0-alpha.2",
            ),
            (
                HistoryTool::Opencode,
                "opencode",
                "homebrew/Cellar/opencode/2.6.7_1/bin/opencode",
                "2.6.7",
            ),
            (
                HistoryTool::Antigravity,
                "agy",
                "homebrew/Caskroom/antigravity-cli/1.6.3,6436761342181376/.homebrew-command-wrappers/agy",
                "1.6.3",
            ),
        ] {
            let machine = Machine::new();

            machine.install(launcher, target);
            assert_eq!(machine.version(tool).as_deref(), Some(version), "{target}");
        }
    }

    #[test]
    fn reads_the_version_of_the_package_a_launcher_belongs_to() {
        let machine = Machine::new();
        let modules = "lib/node_modules/@earendil-works/pi-coding-agent";

        machine.install("pi", &format!("{modules}/dist/bundle/cli.js"));
        machine.write(
            &format!("{modules}/dist/package.json"),
            package("bundled", "9.9.9"),
        );
        assert_eq!(machine.find(HistoryTool::Pi), Found::Unversioned);

        machine.write(
            &format!("{modules}/package.json"),
            package("@earendil-works/pi-coding-agent", "1.12.0"),
        );
        assert_eq!(machine.version(HistoryTool::Pi).as_deref(), Some("1.12.0"));

        machine.write(
            &format!("{modules}/package.json"),
            package("@mariozechner/pi-coding-agent", "0.73.1"),
        );
        assert_eq!(machine.version(HistoryTool::Pi).as_deref(), Some("0.73.1"));
    }

    #[test]
    fn follows_the_scripts_that_pnpm_pi_and_zcode_install() {
        let machine = Machine::new();
        let codex = "pnpm/global/node_modules/@openai/codex";

        machine.write(&format!("{codex}/bin/codex.js"), "");
        machine.write(
            &format!("{codex}/package.json"),
            package("@openai/codex", "0.180.0"),
        );
        for target in [
            machine.path(&format!("{codex}/bin/codex.js")),
            PathBuf::from(format!("../{codex}/bin/codex.js")),
        ] {
            machine.write(
                "bin/codex",
                format!(
                    "#!/bin/sh\nexec node\n# cmd-shim-target={}\n",
                    target.display()
                ),
            );
            assert_eq!(
                machine.version(HistoryTool::Codex).as_deref(),
                Some("0.180.0"),
                "{target:?}"
            );
        }

        machine.install("pi", ".pi/agent/bin/pi");
        machine.write(".pi/agent/install/current-version", "1.11.0\n");
        assert_eq!(machine.version(HistoryTool::Pi).as_deref(), Some("1.11.0"));

        machine.write(".zcode/runtime/releases/4.2.0/bin/zcode.mjs", "");
        machine.write(
            ".zcode/runtime/releases/4.2.0/package.json",
            package("zcode-runtime", "4.2.0"),
        );
        std::os::unix::fs::symlink(
            machine.path(".zcode/runtime/releases/4.2.0"),
            machine.path(".zcode/runtime/current"),
        )
        .unwrap();
        machine.write("bin/zcode", "#!/bin/sh\nexec node \"/opt/zcode.mjs\"\n");
        assert_eq!(machine.find(HistoryTool::Zcode), Found::Unversioned);

        machine.write(
            "bin/zcode",
            format!(
                "#!/usr/bin/env sh\n# was \"/opt/zcode/current/bin/zcode.mjs\"\nexec node \"{}\" \"$@\"\n",
                machine
                    .path(".zcode/runtime/current/bin/zcode.mjs")
                    .display()
            ),
        );
        assert_eq!(
            machine.version(HistoryTool::Zcode).as_deref(),
            Some("4.2.0")
        );
    }

    #[test]
    fn reads_the_version_of_a_mac_app_that_brings_its_own_agent() {
        const INFORMATION: &str = "<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>4.0.0</string>\n\t<key>CFBundleVersion</key>\n\t<string>4.0.0.1961</string>\n</dict>";

        let machine = Machine::new();
        let harness = "Applications/DeepSeek Harness.app/Contents";

        machine.write("Applications/ZCode.app/Contents/Info.plist", INFORMATION);
        machine.write(&format!("{harness}/Info.plist"), INFORMATION);
        machine.install("dsh", &format!("{harness}/Resources/runtime/cli/bin/dsh"));

        for tool in [HistoryTool::Zcode, HistoryTool::Deepseek] {
            assert_eq!(machine.version(tool).as_deref(), Some("4.0.0"), "{tool:?}");
        }
    }

    #[test]
    fn asks_the_grok_that_each_installer_would_start() {
        const NPM: &str = "lib/node_modules/@xai-official/grok/bin";
        let asks = |machine: &Machine, program: &str| match machine.find(HistoryTool::GrokBuild) {
            Found::Answers(asked) => assert_eq!(asked.path, machine.path(program)),
            found => panic!("{program}: {found:?}"),
        };

        for program in [
            ".grok/downloads/agent-host-2.0.25-linux-x86_64",
            ".grok/downloads/grok-macos-aarch64",
            ".grok/bin/grok-1.0.116",
            &format!("{NPM}/grok-native"),
        ] {
            let machine = Machine::new();

            machine.write(program, NATIVE);
            machine.link("grok", program);
            asks(&machine, program);
        }

        let machine = Machine::new();
        let native = format!("{NPM}/grok-native");

        machine.install("grok", &format!("{NPM}/grok"));
        assert_eq!(machine.find(HistoryTool::GrokBuild), Found::Unversioned);

        machine.write(".grok/bin/grok", NATIVE);
        asks(&machine, ".grok/bin/grok");

        machine.write(&native, NATIVE);
        asks(&machine, &native);
    }

    #[test]
    fn never_offers_a_script_or_another_program_to_be_run() {
        let machine = Machine::new();

        assert_eq!(machine.find(HistoryTool::KimiCode), Found::Nothing);

        machine.write("bin/opencode", "#!/bin/sh\nmise exec opencode\n");
        machine.write("bin/kimi", NATIVE);
        machine.write("claude-wrapper", NATIVE);
        machine.link("claude", "claude-wrapper");
        machine.write("antigravity-cli/antigravity", NATIVE);
        machine.link("agy", "antigravity-cli/antigravity");

        for tool in [
            HistoryTool::Opencode,
            HistoryTool::KimiCode,
            HistoryTool::ClaudeCode,
        ] {
            assert_eq!(machine.find(tool), Found::Unversioned, "{tool:?}");
        }

        assert!(matches!(
            machine.find(HistoryTool::Antigravity),
            Found::Answers(program) if program.path.ends_with("antigravity-cli/antigravity")
        ));
    }
}
