mod disk;
mod install;
mod links;
mod record;
mod sync;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};

pub use sync::sync;

const LARGEST_SET: usize = 300;
const MOST_FILES: usize = 512;
const LARGEST_SKILL: u64 = 16 * 1024 * 1024;
const LARGEST_SET_BYTES: u64 = 64 * 1024 * 1024;
const LONGEST_PATH: usize = 1000;

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Wanted {
    pub version: u64,
    pub checksum: String,
}

#[cfg_attr(test, derive(Serialize))]
#[derive(Deserialize, Clone, Debug)]
pub struct List {
    #[serde(flatten)]
    pub wanted: Wanted,
    pub items: Vec<Item>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub name: String,
    pub checksum: String,
    pub files: Vec<SkillFile>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SkillFile {
    pub path: String,
    pub checksum: String,
    pub size: u64,
    pub executable: bool,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "_tag")]
pub enum State {
    Installed,
    Edited { files: Vec<String> },
    InTheWay { paths: Vec<String> },
    Failed { message: String },
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct ItemReport {
    pub name: String,
    pub installed: Option<String>,
    pub state: State,
    pub extras: Vec<String>,
    pub unlinked: Vec<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Report {
    #[serde(flatten)]
    pub wanted: WantedReport,
    pub items: Vec<ItemReport>,
    pub overrides: Vec<String>,
}

#[cfg_attr(test, derive(Deserialize))]
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct WantedReport {
    pub version: u64,
    pub checksum: String,
}

fn is_checksum(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_instruction_file(name: &str) -> bool {
    matches!(name, "AGENTS.md" | "CLAUDE.md")
}

fn is_skill_name(name: &str) -> bool {
    name.len() <= 64
        && name.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
}

impl SkillFile {
    fn is_safe(&self) -> bool {
        is_checksum(&self.checksum)
            && self.path.len() <= LONGEST_PATH
            && !self.path.split('/').any(crate::transfer::unsafe_name)
    }
}

impl Item {
    fn size(&self) -> Option<u64> {
        self.files
            .iter()
            .try_fold(0u64, |total, file| total.checked_add(file.size))
    }

    fn is_safe(&self) -> bool {
        is_checksum(&self.checksum)
            && self.files.iter().all(SkillFile::is_safe)
            && self.size().is_some_and(|size| size <= LARGEST_SKILL)
            && if is_instruction_file(&self.name) {
                matches!(self.files.as_slice(), [file] if file.path == self.name && !file.executable)
            } else {
                is_skill_name(&self.name)
                    && !self.files.is_empty()
                    && self.files.len() <= MOST_FILES
            }
    }
}

impl List {
    pub fn is_safe(&self) -> bool {
        let size = self
            .items
            .iter()
            .try_fold(0u64, |total, item| total.checked_add(item.size()?));

        self.items.len() <= LARGEST_SET
            && self.items.iter().all(Item::is_safe)
            && size.is_some_and(|size| size <= LARGEST_SET_BYTES)
    }
}
