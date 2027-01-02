use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::Item;
use crate::{config, files::replace_private, log, paths};

#[derive(Serialize, Deserialize, Debug)]
pub struct Record {
    #[serde(skip)]
    path: String,
    items: BTreeMap<String, Vec<Item>>,
}

pub fn record_path() -> String {
    paths::join(&config::config_directory(), "skills.json")
}

impl Record {
    pub fn load(path: String) -> Self {
        let read = std::fs::read(&path).ok().and_then(|contents| {
            serde_json::from_slice::<Self>(&contents)
                .inspect_err(|error| {
                    log::warning("Could not read which skills are installed", error);
                })
                .ok()
        });

        Self {
            path,
            items: read.map(|record| record.items).unwrap_or_default(),
        }
    }

    pub fn names(&self) -> Vec<String> {
        self.items.keys().cloned().collect()
    }

    pub fn versions(&self, name: &str) -> &[Item] {
        self.items.get(name).map_or(&[], Vec::as_slice)
    }

    pub fn installed(&self, name: &str) -> Option<&Item> {
        match self.versions(name) {
            [only] => Some(only),
            _ => None,
        }
    }

    pub fn was_installed(&self, name: &str) -> bool {
        self.versions(name)
            .first()
            .is_some_and(|first| !first.files.is_empty())
    }

    pub fn start(&mut self, item: &Item) -> std::io::Result<()> {
        let versions = self.items.entry(item.name.clone()).or_default();

        if versions.is_empty() {
            versions.push(Item {
                name: item.name.clone(),
                checksum: String::new(),
                files: Vec::new(),
            });
        }

        if versions.last() != Some(item) {
            versions.push(item.clone());
        }

        self.save()
    }

    pub fn finish(&mut self, item: &Item) -> std::io::Result<()> {
        if self.installed(&item.name) == Some(item) {
            return Ok(());
        }

        self.items.insert(item.name.clone(), vec![item.clone()]);
        self.save()
    }

    pub fn forget(&mut self, name: &str) -> std::io::Result<()> {
        self.items.remove(name);
        self.save()
    }

    fn save(&self) -> std::io::Result<()> {
        replace_private(&self.path, &serde_json::to_vec(self)?)
    }
}
