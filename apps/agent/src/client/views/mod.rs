mod actions;
pub(super) use actions::detail as action_detail;
mod agent_updates;
mod alerts;
mod cleanup;
mod containers;
mod disk_use;
mod folders;
mod insights;
mod inspections;
pub(super) mod library;
mod limits;
mod machine_removal;
mod machines;
mod problems;
mod projects;
mod repos;
mod sandboxes;
mod sessions;
pub mod settings;
mod skills;
mod t3_sync;
mod tidy;
mod transfers;
mod usage;
mod usage_actions;

use super::arguments::commands;
use super::fallback;
use super::page::{Page, shell_word};
use super::terminal::Screen;
use super::values::count;
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attribution {
    source: Option<Session>,
    reported_origin: Option<ReportedOrigin>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    #[serde(default)]
    earlier_report: bool,
    title: Option<String>,
    #[serde(default)]
    tool: String,
    machine_name: Option<String>,
    session: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReportedOrigin {
    app: String,
    machine_name: Option<String>,
}

impl Attribution {
    fn label(&self) -> String {
        let (app, machine) =
            if let Some(source) = self.source.as_ref().filter(|s| !s.earlier_report) {
                (agent_name(&source.tool), &source.machine_name)
            } else if let Some(origin) = &self.reported_origin {
                (origin.app.as_str(), &origin.machine_name)
            } else {
                return String::new();
            };
        match machine {
            Some(name) => format!("{app} on {name}"),
            None => app.to_owned(),
        }
    }
}

type View = fn(&mut Page, &Value, &Value) -> Option<()>;

fn read<'a, T: Deserialize<'a>>(answer: &'a Value) -> Option<T> {
    T::deserialize(answer).ok()
}

fn repo_name(key: &str) -> &str {
    let name = key.strip_prefix("remote:").unwrap_or(key);
    name.strip_prefix("github.com/").unwrap_or(name)
}

fn place_name<'a>(key: &'a str, path: &'a str) -> &'a str {
    if key.starts_with("root:") {
        path.rsplit(['/', '\\']).next().unwrap_or(path)
    } else {
        repo_name(key)
    }
}

pub fn agent_name(tool: &str) -> &str {
    match tool {
        "claude-code" => "Claude",
        "codex" => "Codex",
        "deepseek" => "DeepSeek",
        "grok-build" => "Grok",
        "pi" => "Pi",
        "opencode" => "OpenCode",
        "kimi-code" => "Kimi Code",
        "antigravity" => "Antigravity",
        "zcode" => "ZCode",
        other => other,
    }
}

fn when(page: &Page, at: Option<Utc>) -> String {
    at.map(|at| page.screen.when(at)).unwrap_or_default()
}

fn more(page: &mut Page, before: Option<&str>) {
    if let Some(before) = before {
        page.hint(
            "There are more. See the next ones with",
            format!("--before {}", shell_word(before)),
        );
    }
}

fn note_more(page: &mut Page, command: &str, shown: usize, more: u64) {
    if more == 0 {
        return;
    }
    let most = commands()
        .iter()
        .find(|known| known.name == command)
        .and_then(|command| command.fields.iter().find(|field| field.key == "limit"))
        .and_then(|field| field.maximum)
        .map_or(u64::MAX, |most| most.unsigned_abs());
    let shown = shown as u64;
    let next = (shown + more).min(most);
    let more = count(more);
    if next > shown {
        page.hint(
            &format!("{more} more. See them with"),
            format!("--limit {next}"),
        );
    } else {
        page.note(format!("{more} more. Add filters to narrow it down."));
    }
}

fn typed<'a>(input: &'a Value, key: &str) -> &'a str {
    input[key].as_str().unwrap_or_default()
}

fn view(command: &str) -> Option<View> {
    Some(match command {
        "projects-list" => projects::list,
        "projects-find" => projects::find,
        "projects-show" => projects::show,
        "projects-create" => projects::created,
        "projects-rename" => projects::renamed,
        "projects-order-services" => projects::ordered,
        "projects-link" | "projects-add-reference" => projects::added,
        "projects-edit-link" | "projects-edit-reference" => projects::changed,
        "projects-unlink" | "projects-remove-reference" => projects::removed,
        "problems-list" => problems::list,
        "problems-update" => problems::posted,
        "problems-edit-update" => problems::edited,
        "problems-delete-update" => problems::deleted,
        "problems-report" => problems::reported,
        "problems-fix" => problems::fixed,
        "problems-merge" => problems::merged,
        "repos-list" => repos::list,
        "repos-show" => repos::show,
        "repos-local" => repos::local,
        "repos-pulls" => repos::pulls,
        command if command.starts_with("files-") => transfers::show,
        "machines-list" => machines::list,
        "containers-logs" => containers::logs,
        "containers-control" => containers::control,
        "containers-check-updates" => containers::check_updates,
        "containers-list" => containers::list,
        "alerts-list" => alerts::list,
        "machines-show" => machines::show,
        "sessions-list" => sessions::list,
        "sessions-search" => sessions::search,
        "sessions-show" => sessions::show,
        "sessions-timeline" => sessions::timeline,
        "usage-show" => usage::show,
        "usage-actions" => usage_actions::show,
        "limits-show" => limits::show,
        "limits-refresh" => limits::refresh,
        "insights-show" => insights::show,
        "insights-failures" => insights::failures_list,
        "library-list" | "library-search" => library::list,
        "library-show" => library::show,
        "library-comment" => library::comment,
        "library-display" => library::display,
        "library-organize" => library::organize,
        "library-save" => library::saved,
        "library-download" => library::downloaded,
        "library-edit" => library::edited,
        "library-archive" => library::archived,
        "library-trashed" => library::trashed,
        "library-trash" => library::trash,
        "library-cancel" => library::cancel,
        "library-storage" => library::storage,
        "library-restore" => library::restored,
        "caches-list" => disk_use::package_caches,
        "actions-list" => actions::list,
        "actions-run" | "caches-cleanup" | "containers-cleanup" | "containers-update"
        | "skills-publish" => actions::started,
        "skills-show" => skills::show,
        "skills-write" => skills::written,
        "skills-remove" => skills::removed,
        "skills-discard" => skills::discarded,
        "settings-list" => settings::list,
        "settings-set" => settings::changed,
        "login" => signed_in,
        "logout" => signed_out,
        "guide" => guide,
        _ => return None,
    })
}

pub fn text(command: &str, answer: &Value, input: &Value, screen: &Screen) -> String {
    if *answer == serde_json::json!({"changed": false}) {
        return "Nothing changed.\n".into();
    }
    let mut page = Page::new(screen);
    match view(command).and_then(|view| view(&mut page, answer, input)) {
        Some(()) => page.finish(),
        None => fallback::text(answer),
    }
}

fn signed_in(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    page.title(format!("Signed in to {}.", answer["hub"].as_str()?));
    page.hint("See your projects with", "fleetfrog projects");
    page.hint("See everything else with", "fleetfrog --help");
    Some(())
}

fn signed_out(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    match answer["hub"].as_str() {
        Some(hub) => page.title(format!("Signed out of {hub}.")),
        None => page.title("You weren't signed in."),
    }
    Some(())
}

fn guide(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    for line in answer.as_str()?.lines() {
        match line.trim_start_matches('#') {
            title if title.len() < line.len() => page.heading(title),
            _ => {
                page.prose(0, super::terminal::Tone::Plain, line, None);
                if line.is_empty() {
                    page.gap();
                }
            }
        }
    }
    Some(())
}

#[cfg(test)]
mod tests;
