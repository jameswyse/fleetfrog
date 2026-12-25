use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::content::clean;
use super::sources::{file_stamp, tool_homes};
use super::transcript::{open, read_line};
use crate::protocol::HistoryTool;

const LONGEST_TITLE: usize = 500;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedTitle {
    pub text: Option<String>,
    automatic: bool,
}

fn tidy(title: &str) -> Option<String> {
    let mut title = clean(title.trim());

    title.truncate(title.floor_char_boundary(LONGEST_TITLE));
    (!title.is_empty()).then_some(title)
}

fn recorded(tool: HistoryTool, row: &Value) -> Option<SavedTitle> {
    let (title, automatic) = match (tool, row["type"].as_str()?) {
        (HistoryTool::ClaudeCode, "custom-title") => (row["customTitle"].as_str()?, false),
        (HistoryTool::ClaudeCode, "ai-title") => (row["aiTitle"].as_str()?, true),
        (HistoryTool::Deepseek, "session/title") if row["data"]["source"]["kind"] != "fallback" => {
            (row["data"]["title"].as_str()?, false)
        }
        (HistoryTool::Pi, "session_info") => (row["name"].as_str().unwrap_or_default(), false),
        _ => return None,
    };

    Some(SavedTitle {
        text: tidy(title),
        automatic,
    })
}

pub(super) fn read_title(tool: HistoryTool, row: &Value, saved: &mut Option<SavedTitle>) {
    let is_chosen = saved
        .as_ref()
        .is_some_and(|saved| saved.text.is_some() && !saved.automatic);

    if let Some(title) = recorded(tool, row).filter(|title| !(title.automatic && is_chosen)) {
        *saved = Some(title);
    }
}

struct CodexName {
    updated_at: String,
    text: Option<String>,
}

#[derive(Default)]
pub struct CodexNames {
    files: Vec<(PathBuf, u64, i64)>,
    names: HashMap<String, CodexName>,
}

impl CodexNames {
    pub fn get(&self, session: &str) -> Option<Option<String>> {
        self.names.get(session).map(|name| name.text.clone())
    }

    pub fn refreshed(self) -> Self {
        let files: Vec<_> = tool_homes(HistoryTool::Codex)
            .map(|home| home.path.join("session_index.jsonl"))
            .filter_map(|path| {
                let (size, modified) = file_stamp(&path)?;

                Some((path, size, modified))
            })
            .collect();

        if files == self.files {
            return self;
        }

        let mut names: HashMap<String, CodexName> = HashMap::new();

        for (path, ..) in &files {
            let Some(mut input) = path.to_str().and_then(|path| open(path, 0).ok()) else {
                continue;
            };
            let mut buffer = Vec::new();
            let mut latest = HashMap::new();

            while let Ok(Some(line)) = read_line(&mut input, &mut buffer) {
                if let Some(row) = line.row
                    && let (Some(session), Some(name)) =
                        (row["id"].as_str(), row["thread_name"].as_str())
                {
                    let name = CodexName {
                        updated_at: row["updated_at"].as_str().unwrap_or_default().to_owned(),
                        text: tidy(name),
                    };

                    latest.insert(session.to_ascii_lowercase(), name);
                }
            }

            for (session, name) in latest {
                if names
                    .get(&session)
                    .is_none_or(|known| known.updated_at <= name.updated_at)
                {
                    names.insert(session, name);
                }
            }
        }

        Self { files, names }
    }
}
