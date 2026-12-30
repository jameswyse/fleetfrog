use super::super::page::{Page, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::counted;
use super::{note_more, read, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Problems {
    problems: Vec<Problem>,
    more: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    #[serde(flatten)]
    attribution: super::Attribution,
    title: String,
    description: Option<String>,
    workaround: Option<String>,
    reports: u64,
    status: String,
    project_id: Option<String>,
    project_name: Option<String>,
    cost: Option<String>,
    #[serde(default)]
    came_back: bool,
    reported_at: Option<Utc>,
    closing: Option<Closing>,
    #[serde(default)]
    merged: Vec<Duplicate>,
    #[serde(default)]
    updates: Vec<Update>,
    #[serde(default)]
    update_count: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Update {
    text: String,
    author: Option<String>,
    created_at: Utc,
    #[serde(flatten)]
    attribution: super::Attribution,
}

#[derive(Deserialize)]
struct Duplicate {
    #[serde(flatten)]
    attribution: super::Attribution,
    title: String,
    description: Option<String>,
    workaround: Option<String>,
    cost: Option<String>,
    status: String,
    closing: Option<Closing>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Closing {
    #[serde(flatten)]
    attribution: super::Attribution,
    note: Option<String>,
    closed_at: Option<Utc>,
}

fn closed_by(closing: Option<&Closing>) -> String {
    match closing.map(|entry| entry.attribution.label()) {
        Some(label) if !label.is_empty() => format!("Closed by {label}"),
        _ => String::new(),
    }
}

impl Problem {
    pub fn is_open(&self) -> bool {
        self.status == "open"
    }
}

fn reports(problem: &Problem) -> String {
    counted(problem.reports, "report", "reports")
}

pub fn brief(page: &mut Page, problem: &Problem) {
    page.prose(2, Tone::Plain, &one_line(&problem.title), None);
    let seen = when(page, problem.reported_at);
    let reports = reports(problem);
    let back = if problem.came_back {
        "came back after a fix"
    } else {
        ""
    };
    page.facts(
        4,
        &[
            &reports,
            &seen,
            back,
            &problem.attribution.label(),
            &closed_by(problem.closing.as_ref()),
        ],
        None,
    );
    if let Some(description) = &problem.description {
        page.prose(
            4,
            Tone::Quiet,
            &format!("description: {}", one_line(description)),
            Some(2),
        );
    }
    let workaround = problem
        .workaround
        .as_deref()
        .map_or("no workaround yet".into(), |text| {
            format!("workaround: {}", one_line(text))
        });
    page.prose(4, Tone::Quiet, &workaround, Some(2));
    details(page, problem);
}

fn full(page: &mut Page, problem: &Problem) {
    page.prose(2, Tone::Strong, &one_line(&problem.title), None);
    let seen = when(page, problem.reported_at);
    let back = if problem.came_back {
        "came back after a fix"
    } else {
        ""
    };
    let cost = problem
        .cost
        .as_deref()
        .map(|cost| format!("cost: {cost}"))
        .unwrap_or_default();
    page.facts(
        4,
        &[
            &reports(problem),
            &seen,
            back,
            &cost,
            &problem.attribution.label(),
        ],
        None,
    );
    if let Some(description) = &problem.description {
        page.prose(4, Tone::Plain, &format!("Description: {description}"), None);
    }
    let workaround = problem.workaround.as_deref();
    let workaround = match (workaround, &problem.description) {
        (Some(text), Some(_)) => format!("Workaround: {text}"),
        (Some(text), None) => text.to_owned(),
        (None, _) => "No workaround yet.".to_owned(),
    };
    page.prose(4, Tone::Plain, &workaround, None);
    details(page, problem);
}

fn details(page: &mut Page, problem: &Problem) {
    for update in &problem.updates {
        let author = update
            .author
            .as_deref()
            .map_or_else(|| "Owner".into(), |id| format!("Client {id}"));
        let at = when(page, Some(update.created_at));
        let session = update
            .attribution
            .source
            .as_ref()
            .and_then(|source| source.session.as_deref())
            .unwrap_or_default();
        let label = if problem.update_count > problem.updates.len() {
            format!("Latest of {} updates", problem.update_count)
        } else {
            "Update".into()
        };
        page.facts(
            4,
            &[&label, &author, &at, session, &update.attribution.label()],
            None,
        );
        page.prose(6, Tone::Plain, &one_line(&update.text), None);
    }
    for duplicate in &problem.merged {
        page.prose(
            4,
            Tone::Quiet,
            &format!(
                "Merged ({}): {}",
                duplicate.status,
                one_line(&duplicate.title)
            ),
            None,
        );
        let label = duplicate.attribution.label();
        let closed = closed_by(duplicate.closing.as_ref());
        if !label.is_empty() || !closed.is_empty() {
            page.facts(6, &[&label, &closed], None);
        }
        if let Some(cost) = &duplicate.cost {
            page.prose(6, Tone::Quiet, &format!("Cost: {}", one_line(cost)), None);
        }
        if let Some(note) = duplicate
            .closing
            .as_ref()
            .and_then(|closing| closing.note.as_deref())
        {
            page.prose(6, Tone::Quiet, note, None);
        }
        if let Some(description) = &duplicate.description {
            page.prose(6, Tone::Plain, &format!("Description: {description}"), None);
        }
        if let Some(text) = &duplicate.workaround {
            let workaround = if duplicate.description.is_some() {
                format!("Workaround: {text}")
            } else {
                text.to_owned()
            };
            page.prose(6, Tone::Plain, &workaround, None);
        }
    }
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Problems { problems, more } = read(answer)?;
    let project = typed(input, "project");
    if problems.is_empty() {
        if input["status"].is_string()
            || input["search"].is_string()
            || input["problem"].is_string()
        {
            page.title("No matching problems.");
            return Some(());
        }
        page.title(if project.is_empty() {
            "No open problems."
        } else {
            "No problems have been reported here."
        });
        page.hint(
            "When something in a project trips you up, record it with",
            "fleetfrog problems report '<what goes wrong>' --project <project> --workaround '<how to get past it>'",
        );
        return Some(());
    }
    let shown = problems.len() as u64;
    if project.is_empty() {
        let (one, many) = match problems[0].status.as_str() {
            "fixed" => ("fixed problem", "fixed problems"),
            "dismissed" => (
                "problem marked as not worth fixing",
                "problems marked as not worth fixing",
            ),
            _ => ("open problem", "open problems"),
        };
        page.title(counted(shown + more, one, many));
        let mut projects: Vec<(&str, &str)> = Vec::new();
        for problem in &problems {
            let project = (
                problem.project_id.as_deref()?,
                problem.project_name.as_deref()?,
            );
            if !projects.contains(&project) {
                projects.push(project);
            }
        }
        let shared = |name| projects.iter().filter(|(_, other)| *other == name).count() > 1;
        for (id, name) in &projects {
            super::projects::heading(page, name);
            if shared(*name) {
                page.facts(2, &[], Some(id));
            }
            for problem in &problems {
                if problem.project_id.as_deref() == Some(id) {
                    brief(page, problem);
                }
            }
        }
        let (id, name) = projects[0];
        page.hint(
            "See all statuses for one project with",
            format!(
                "fleetfrog problems list {}",
                shell_word(if shared(name) { id } else { name })
            ),
        );
    } else {
        for (status, title) in [
            ("open", "Open"),
            ("dismissed", "Won't fix"),
            ("fixed", "Fixed"),
        ] {
            let mut group = problems.iter().filter(|p| p.status == status).peekable();
            if group.peek().is_none() {
                continue;
            }
            page.heading(title);
            for (at, problem) in group.enumerate() {
                if status == "open" {
                    if at > 0 {
                        page.gap();
                    }
                    full(page, problem);
                    continue;
                }
                page.prose(2, Tone::Plain, &one_line(&problem.title), None);
                let closing = problem.closing.as_ref();
                let closed = when(page, closing.and_then(|closing| closing.closed_at));
                let note = closing.and_then(|closing| closing.note.as_deref());
                page.facts(
                    4,
                    &[
                        &reports(problem),
                        &problem.attribution.label(),
                        &closed_by(closing),
                        &closed,
                    ],
                    None,
                );
                if let Some(note) = note {
                    page.prose(4, Tone::Quiet, note, Some(2));
                }
                details(page, problem);
            }
        }
    }
    note_more(page, "problems-list", problems.len(), more);
    Some(())
}

pub fn posted(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    answer["recordId"].as_str()?;
    page.title("Posted the update.");
    Some(())
}

pub fn edited(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    answer["updateId"].as_str()?;
    page.title("Saved the update.");
    Some(())
}

pub fn deleted(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    answer["updateId"].as_str()?;
    page.title("Deleted the update.");
    Some(())
}

pub fn reported(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    answer["recordId"].as_str()?;
    page.title(if input["problem"].is_string() {
        "Counted another report of that problem."
    } else {
        "Reported. Agents working on the project will see it."
    });
    Some(())
}

pub fn merged(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    answer["into"].as_str()?;
    page.title("Merged the problems. Both IDs still work.");
    Some(())
}

pub fn fixed(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    answer["recordId"].as_str()?;
    page.title("Marked as fixed. It opens again if someone reports it.");
    Some(())
}
