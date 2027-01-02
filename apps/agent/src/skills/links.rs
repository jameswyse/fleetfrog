use std::io;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use super::disk::{self, Folder};
use super::install::{Home, SKILLS};

const CLAUDE_SKILLS: &str = ".claude/skills";
const AGENTS_FILE: &str = ".agents/AGENTS.md";

fn leads_to(link: &Path, target: &Path) -> bool {
    std::fs::read_link(link).is_ok_and(|to| {
        let to = link.parent().unwrap_or(Path::new("/")).join(to);

        match (to.canonicalize(), target.canonicalize()) {
            (Ok(to), Ok(target)) => to == target,
            _ => crate::paths::normalize(&to.to_string_lossy()) == target.to_string_lossy(),
        }
    })
}

fn link(at: &Path, to: &Path, target: &Path) -> io::Result<bool> {
    match std::fs::symlink_metadata(at) {
        Ok(_) => Ok(leads_to(at, target)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => symlink(to, at).map(|()| true),
        Err(error) => Err(error),
    }
}

fn unlink(at: &Path, target: &Path) {
    if std::fs::symlink_metadata(at).is_ok_and(|found| found.is_symlink()) && leads_to(at, target) {
        let _ = std::fs::remove_file(at);
    }
}

pub struct CodexInstructions {
    pub unlinked: Vec<String>,
    pub overrides: Vec<String>,
}

impl Home<'_> {
    fn claude_shares_skills(&self) -> bool {
        match (
            self.0.join(CLAUDE_SKILLS).canonicalize(),
            self.0.join(SKILLS).canonicalize(),
        ) {
            (Ok(claude), Ok(skills)) => claude == skills,
            _ => false,
        }
    }

    pub fn link_skill(&self, name: &str) -> Vec<String> {
        if self.claude_shares_skills() {
            return Vec::new();
        }

        let folder = self.0.join(CLAUDE_SKILLS);
        let at = folder.join(name);
        let linked = match disk::folder(self.0, Path::new(CLAUDE_SKILLS)) {
            Ok(Folder::Blocked(path)) => return vec![self.shorten(&path)],
            Ok(Folder::Missing) => std::fs::create_dir_all(&folder),
            Ok(Folder::Real) => Ok(()),
            Err(error) => Err(error),
        }
        .and_then(|()| {
            link(
                &at,
                &Path::new("../..").join(SKILLS).join(name),
                &self.0.join(SKILLS).join(name),
            )
        });

        if linked.unwrap_or(false) {
            Vec::new()
        } else {
            vec![self.shorten(&at)]
        }
    }

    pub fn unlink_skill(&self, name: &str) {
        if matches!(
            disk::folder(self.0, Path::new(CLAUDE_SKILLS)),
            Ok(Folder::Real)
        ) {
            unlink(
                &self.0.join(CLAUDE_SKILLS).join(name),
                &self.0.join(SKILLS).join(name),
            );
        }
    }

    pub fn link_codex(&self, codex_homes: &[PathBuf]) -> CodexInstructions {
        let target = self.0.join(AGENTS_FILE);
        let mut instructions = CodexInstructions {
            unlinked: Vec::new(),
            overrides: Vec::new(),
        };

        for home in codex_homes {
            let at = home.join("AGENTS.md");
            let linked = if home.is_symlink() {
                leads_to(&at, &target)
            } else {
                link(&at, &target, &target).unwrap_or(false)
            };

            if !linked {
                instructions.unlinked.push(self.shorten(&at));
            }

            let replacement = home.join("AGENTS.override.md");

            if std::fs::read_to_string(&replacement).is_ok_and(|text| !text.trim().is_empty()) {
                instructions.overrides.push(self.shorten(&replacement));
            }
        }

        instructions
    }

    pub fn unlink_codex(&self, codex_homes: &[PathBuf]) {
        for home in codex_homes.iter().filter(|home| !home.is_symlink()) {
            unlink(&home.join("AGENTS.md"), &self.0.join(AGENTS_FILE));
        }
    }
}
