use std::borrow::Cow;
use std::collections::BTreeSet;
use std::io;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::claude;
use super::sources::SessionFile;
use crate::paths;
use crate::protocol::HistoryTool;

const LONGEST_PATH: usize = 4096;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct WorkedFolders {
    pub folders: BTreeSet<String>,
    #[serde(default)]
    pub commands: BTreeSet<String>,
}

fn session_folders(tool: HistoryTool, row: &Value) -> impl Iterator<Item = Cow<'_, str>> {
    let named = match tool {
        HistoryTool::Codex => [row["payload"]["cwd"].as_str(), None],
        HistoryTool::KimiCode => [row["environmentDisclosure"]["cwd"].as_str(), None],
        HistoryTool::ClaudeCode => [
            row["cwd"].as_str(),
            claude::progress(row).and_then(|inner| inner["cwd"].as_str()),
        ],
        _ => [None, None],
    };

    named
        .into_iter()
        .flatten()
        .map(absolute)
        .filter(|folder| folder.starts_with('/'))
}

fn arguments_in(text: &Value, names: &[&str]) -> Option<String> {
    let text = text
        .as_str()
        .filter(|text| names.iter().any(|name| text.contains(name)))?;
    let arguments: Value = serde_json::from_str(text).ok()?;

    names
        .iter()
        .find_map(|name| arguments[*name].as_str())
        .map(str::to_owned)
}

fn folders_in_script(script: &str) -> Vec<Cow<'_, str>> {
    static FOLDER_OR_TEXT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r#"(?:\bworkdir|"workdir"|'workdir')\s*[:=]\s*"#,
            r#"(?:("(?:[^"\\\n]|\\.)*")|'([^'\\\n]*)'|`([^`\\$]*)`)"#,
            r#"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`"#,
        ))
        .unwrap()
    });

    if !script.contains("workdir") {
        return Vec::new();
    }

    FOLDER_OR_TEXT
        .captures_iter(script)
        .filter_map(|found| {
            if let Some(quoted) = found.get(1) {
                return serde_json::from_str::<String>(quoted.as_str())
                    .ok()
                    .map(Cow::Owned);
            }

            let plain = found.get(2).or_else(|| found.get(3))?;

            Some(Cow::Borrowed(plain.as_str()))
        })
        .collect()
}

fn codex_command_folders(payload: &Value) -> Vec<Cow<'_, str>> {
    match payload["type"].as_str() {
        Some("item_completed") => text(&payload["item"]["cwd"]),
        Some("local_shell_call") => text(&payload["action"]["working_directory"]),
        Some("function_call") => arguments_in(&payload["arguments"], &["workdir"])
            .map(Cow::Owned)
            .into_iter()
            .collect(),
        Some("custom_tool_call") if payload["name"] == "exec" => {
            folders_in_script(payload["input"].as_str().unwrap_or_default())
        }
        _ => Vec::new(),
    }
}

fn text(value: &Value) -> Vec<Cow<'_, str>> {
    value.as_str().map(Cow::Borrowed).into_iter().collect()
}

fn each_text<'a>(
    calls: &'a Value,
    folder: impl Fn(&'a Value) -> Option<&'a str>,
) -> Vec<Cow<'a, str>> {
    calls
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(folder)
        .map(Cow::Borrowed)
        .collect()
}

fn command_folders(tool: HistoryTool, row: &Value) -> Vec<Cow<'_, str>> {
    match tool {
        HistoryTool::Codex => codex_command_folders(&row["payload"]),
        HistoryTool::KimiCode => text(&row["event"]["display"]["cwd"]),
        HistoryTool::Antigravity => {
            each_text(&row["tool_calls"], |call| call["args"]["Cwd"].as_str())
        }
        HistoryTool::GrokBuild => each_text(&row["message"]["content"], |part| {
            ["working_directory", "workingDirectory"]
                .into_iter()
                .find_map(|name| part["input"][name].as_str())
        }),
        HistoryTool::Deepseek => match row["type"].as_str() {
            Some("tool/call") => arguments_in(&row["data"]["arguments"], &["workdir", "cwd"])
                .map(Cow::Owned)
                .into_iter()
                .collect(),
            Some("tool/result") => text(&row["data"]["meta"]["cwd"]),
            _ => Vec::new(),
        },
        HistoryTool::ClaudeCode | HistoryTool::Opencode | HistoryTool::Pi | HistoryTool::Zcode => {
            Vec::new()
        }
    }
}

fn absolute(folder: &str) -> Cow<'_, str> {
    if folder.starts_with("file:") {
        let path = url::Url::parse(folder)
            .ok()
            .and_then(|address| address.to_file_path().ok())
            .and_then(|path| path.into_os_string().into_string().ok());

        return Cow::Owned(path.unwrap_or_default());
    }
    if folder.starts_with('~') {
        return Cow::Owned(paths::expand_home(folder, &paths::home()));
    }

    Cow::Borrowed(folder)
}

fn is_usable(folder: &str) -> bool {
    !folder.is_empty() && folder.len() <= LONGEST_PATH && !folder.contains('\0')
}

impl WorkedFolders {
    fn add_command(&mut self, folder: &str) {
        let folder = absolute(folder);

        if is_usable(&folder) && !self.commands.contains(&*folder) {
            self.commands.insert(folder.into_owned());
        }
    }

    pub(super) fn add_row(&mut self, tool: HistoryTool, row: &Value) {
        for folder in session_folders(tool, row) {
            if !self.folders.contains(&*folder) {
                self.folders.insert(folder.into_owned());
            }
        }
        for folder in command_folders(tool, row) {
            self.add_command(&folder);
        }
    }

    pub(super) fn include_row(&self, tool: HistoryTool, row: &Value) -> bool {
        session_folders(tool, row).all(|folder| self.folders.contains(&*folder))
            && command_folders(tool, row)
                .iter()
                .map(|folder| absolute(folder))
                .filter(|folder| is_usable(folder))
                .all(|folder| self.commands.contains(&*folder))
    }

    pub(super) fn add_from_database(&mut self, file: &SessionFile) -> io::Result<()> {
        let folders = if let Some(session) = file.opencode() {
            session.command_folders()?
        } else if let Some(session) = file.zcode() {
            session.command_folders()?
        } else if let Some(session) = file.grok() {
            super::grok_calls::command_folders(session)?
        } else {
            return Ok(());
        };

        for folder in folders {
            self.add_command(&folder);
        }

        Ok(())
    }

    pub(super) fn command_places(&self) -> impl Iterator<Item = Cow<'_, str>> {
        let (known, relative): (Vec<_>, Vec<_>) = self
            .commands
            .iter()
            .partition(|folder| folder.starts_with('/'));

        known
            .into_iter()
            .map(|folder| Cow::Borrowed(folder.as_str()))
            .chain(relative.into_iter().flat_map(|folder| {
                self.folders
                    .iter()
                    .map(move |session| Cow::Owned(format!("{session}/{folder}")))
            }))
    }
}
