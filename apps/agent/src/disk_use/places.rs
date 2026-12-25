use std::path::{Path, PathBuf};

use crate::history::sources::folders_with_sessions;
use crate::protocol::HistoryTool;

const PACKAGE_CACHES: &[(&str, &str)] = &[
    ("pnpm", ".local/share/pnpm/store"),
    ("pnpm", ".cache/pnpm"),
    ("pnpm", "Library/pnpm/store"),
    ("pnpm", "Library/Caches/pnpm"),
    ("npm", ".npm"),
    ("Yarn", ".yarn/berry/cache"),
    ("Yarn", ".cache/yarn"),
    ("Yarn", "Library/Caches/Yarn"),
    ("Bun", ".bun/install/cache"),
    ("Deno", ".cache/deno"),
    ("Deno", "Library/Caches/deno"),
    ("Cargo", ".cargo/registry"),
    ("Cargo", ".cargo/git"),
    ("Go", "go/pkg/mod"),
    ("Go", ".cache/go-build"),
    ("Go", "Library/Caches/go-build"),
    ("pip", ".cache/pip"),
    ("pip", "Library/Caches/pip"),
    ("uv", ".cache/uv"),
    ("Gradle", ".gradle/caches"),
    ("Maven", ".m2/repository"),
    ("Homebrew", "Library/Caches/Homebrew"),
    ("CocoaPods", "Library/Caches/CocoaPods"),
    ("Playwright", ".cache/ms-playwright"),
    ("Playwright", "Library/Caches/ms-playwright"),
    ("Xcode", "Library/Developer/Xcode/DerivedData"),
];

pub struct Place {
    pub name: &'static str,
    pub path: PathBuf,
}

fn is_linked(home: &Path, folder: &Path) -> bool {
    let below_home: Vec<&Path> = folder
        .ancestors()
        .take_while(|ancestor| *ancestor != home)
        .collect();

    below_home.into_iter().rev().any(Path::is_symlink)
}

pub fn package_caches(home: &Path) -> Vec<Place> {
    PACKAGE_CACHES
        .iter()
        .filter(|(_, folder)| !is_linked(home, &home.join(folder)))
        .map(|(name, folder)| Place {
            name,
            path: home.join(folder),
        })
        .collect()
}

fn tool_name(tool: HistoryTool) -> &'static str {
    match tool {
        HistoryTool::Codex => "Codex",
        HistoryTool::ClaudeCode => "Claude Code",
        HistoryTool::Deepseek => "DeepSeek",
        HistoryTool::GrokBuild => "Grok Build",
        HistoryTool::Pi => "Pi",
        HistoryTool::Opencode => "OpenCode",
        HistoryTool::KimiCode => "Kimi Code",
        HistoryTool::Antigravity => "Antigravity",
        HistoryTool::Zcode => "ZCode",
    }
}

pub fn session_places() -> Vec<Place> {
    HistoryTool::ALL
        .iter()
        .flat_map(|tool| {
            folders_with_sessions(*tool).into_iter().map(|path| Place {
                name: tool_name(*tool),
                path,
            })
        })
        .collect()
}
