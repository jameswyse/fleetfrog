use super::super::page::{Page, cell, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::{count, counted};
use super::{read, typed, when};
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
    title: String,
    workaround: Option<String>,
    reports: u64,
    status: String,
    project_name: Option<String>,
    cost: Option<String>,
    #[serde(default)]
    came_back: bool,
    reported_at: Option<Utc>,
    closing: Option<Closing>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Closing {
    note: Option<String>,
    closed_at: Option<Utc>,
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
    let workaround = problem
        .workaround
        .as_deref()
        .map_or("no workaround yet".into(), |text| {
            format!("workaround: {}", one_line(text))
        });
    page.facts(4, &[&reports, &seen, back], None);
    page.line(4, &[cell(workaround).quiet()]);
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
    page.facts(4, &[&reports(problem), &seen, back, &cost], None);
    let workaround = problem.workaround.as_deref();
    page.prose(
        4,
        Tone::Plain,
        workaround.unwrap_or("No workaround yet."),
        None,
    );
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Problems { problems, more } = read(answer)?;
    let project = typed(input, "project");
    if problems.is_empty() {
        page.title(if project.is_empty() {
            "No open problems."
        } else {
            "No problems have been reported here."
        });
        page.note("When something in a project trips you up, record it with fleetfrog problems report '<what goes wrong>' --project <project> --workaround '<how to get past it>'.");
        return Some(());
    }
    let shown = problems.len() as u64;
    if project.is_empty() {
        page.title(counted(shown + more, "open problem", "open problems"));
        let mut names: Vec<&str> = Vec::new();
        for problem in &problems {
            let name = problem.project_name.as_deref()?;
            if !names.contains(&name) {
                names.push(name);
            }
        }
        for name in &names {
            super::projects::heading(page, name);
            for problem in &problems {
                if problem.project_name.as_deref() == Some(name) {
                    brief(page, problem);
                }
            }
        }
        page.note(format!(
            "See one project's in full with fleetfrog problems {}.",
            shell_word(names[0])
        ));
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
                page.facts(4, &[&closed, &reports(problem)], None);
                if let Some(note) = note {
                    page.prose(4, Tone::Quiet, note, Some(2));
                }
            }
        }
    }
    if more > 0 {
        let scope = if project.is_empty() {
            String::new()
        } else {
            format!(" {}", shell_word(project))
        };
        page.note(format!(
            "{} more. See them all with fleetfrog problems{scope} --limit {}.",
            count(more),
            shown + more
        ));
    }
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

pub fn fixed(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    answer["recordId"].as_str()?;
    page.title("Marked as fixed. It opens again if someone reports it.");
    Some(())
}
