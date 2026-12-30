use super::super::page::{Cell, Page, cell, column, shell_word};
use super::super::terminal::Tone;
use super::super::values::counted;
use super::problems::{Problem, brief};
use super::repos::{Copy, machines, work, work_cell};
use super::{read, repo_name, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

const RECORDS: usize = 10;

#[derive(Deserialize)]
struct Projects {
    projects: Vec<Named>,
}

#[derive(Deserialize)]
struct Named {
    name: String,
    repos: Option<u64>,
}

#[derive(Deserialize)]
struct Found {
    matches: Vec<Project>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    name: String,
    links: Option<Vec<Link>>,
    #[serde(default)]
    references: Vec<Reference>,
    #[serde(default)]
    records: Vec<Record>,
    #[serde(default)]
    problems: Vec<Problem>,
    #[serde(default)]
    more_problems: u64,
    #[serde(default)]
    library_items: u64,
}

#[derive(Deserialize)]
struct Link {
    key: String,
    title: Option<String>,
    purpose: String,
    copies: Vec<Copy>,
}

#[derive(Deserialize)]
struct Reference {
    label: String,
    purpose: String,
    environment: Option<String>,
    target: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    #[serde(flatten)]
    attribution: super::Attribution,
    kind: String,
    title: String,
    recorded_at: Option<Utc>,
    replaced_by: Option<String>,
}

fn names(page: &mut Page, projects: &[Named]) {
    let rows: Vec<Vec<Cell>> = projects
        .iter()
        .map(|project| {
            vec![
                cell(&project.name).strong(),
                cell(project.repos.map(|n| n.to_string()).unwrap_or_default()),
            ]
        })
        .collect();
    page.table(
        0,
        &[column("PROJECT").shrinks_to(12), column("REPOS").right()],
        &rows,
    );
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Projects { projects } = read(answer)?;
    let Some(first) = projects.first() else {
        if input["name"].is_string() {
            page.title("No project has that name.");
            page.hint("See them all with", "fleetfrog projects");
        } else {
            page.title("No projects yet.");
            page.hint("Create one with", "fleetfrog projects create 'My project'");
        }
        return Some(());
    };
    names(page, &projects);
    page.hint(
        "Open one with",
        format!("fleetfrog projects show {}", shell_word(&first.name)),
    );
    Some(())
}

pub fn find(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Found { matches } = read(answer)?;
    match &matches[..] {
        [] => {
            let typed = ["remote", "jira", "path"]
                .iter()
                .any(|k| input[k].is_string());
            page.title(if typed {
                "No project matches that."
            } else {
                "No project includes this folder."
            });
            page.hint("See your projects with", "fleetfrog projects");
            page.hint(
                "Add a repo to one with",
                "fleetfrog projects link <project> <repo>",
            );
        }
        [project] => {
            page.title(&project.name);
            repos(page, project.links.as_deref().unwrap_or_default());
            references(page, &project.references);
            if input["only"].is_string() {
                return Some(());
            }
            page.hint(
                "See its decisions, problems and other repos with",
                format!("fleetfrog projects show {}", shell_word(&project.name)),
            );
        }
        several => {
            page.title(format!("{} projects match.", several.len()));
            for project in several {
                page.line(2, &[cell(&project.name)]);
            }
            page.hint(
                "Open one with",
                format!("fleetfrog projects show {}", shell_word(&several[0].name)),
            );
        }
    }
    Some(())
}

pub fn show(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    details(page, &read(answer)?);
    Some(())
}

fn target(reference: &Reference) -> (&str, String) {
    let field = |key: &str| reference.target[key].as_str().unwrap_or_default();
    match reference.target["_tag"].as_str().unwrap_or_default() {
        "JiraProject" => ("Jira", format!("{} on {}", field("key"), field("site"))),
        "JiraBoard" => (
            "Jira board",
            format!("{} on {}", field("boardId"), field("site")),
        ),
        "SentryProject" => ("Sentry", field("organization").to_owned()),
        "AwsAccount" => (
            "AWS",
            [field("accountId"), field("region")]
                .join(" ")
                .trim()
                .into(),
        ),
        "Folder" => ("Folder", field("path").to_owned()),
        other => (other, String::new()),
    }
}

fn repos(page: &mut Page, links: &[Link]) {
    if !links.is_empty() {
        page.heading("Repos");
        let rows: Vec<Vec<Cell>> = links
            .iter()
            .map(|link| {
                let place = machines(&link.copies);
                vec![
                    cell(link.title.as_deref().unwrap_or(repo_name(&link.key))),
                    work_cell(&work(&link.copies)),
                    cell(&link.purpose).quiet(),
                    cell(if place.is_empty() {
                        "no copies"
                    } else {
                        &place
                    })
                    .quiet(),
                ]
            })
            .collect();
        page.table(
            2,
            &[
                column("REPO").shrinks_to(16),
                column("LOCAL WORK").gives_way_to(24),
                column("PURPOSE").shrinks_to(12).optional(),
                column("MACHINES").shrinks_to(10).optional(),
            ],
            &rows,
        );
    }
}

fn references(page: &mut Page, references: &[Reference]) {
    if !references.is_empty() {
        page.heading("Services and folders");
        let rows: Vec<Vec<Cell>> = references
            .iter()
            .map(|reference| {
                let (kind, place) = target(reference);
                vec![
                    cell(&reference.label),
                    cell(kind),
                    cell(place),
                    cell(&reference.purpose).quiet(),
                    cell(reference.environment.as_deref().unwrap_or_default()).quiet(),
                ]
            })
            .collect();
        page.table(
            2,
            &[
                column("").shrinks_to(10),
                column(""),
                column("").shrinks_to(12),
                column("").shrinks_to(12).optional(),
                column("").optional(),
            ],
            &rows,
        );
    }
}

fn details(page: &mut Page, project: &Project) {
    let name = shell_word(&project.name);
    page.title(&project.name);
    let Some(links) = &project.links else {
        page.hint(
            "See what's in it with",
            format!("fleetfrog projects show {name}"),
        );
        return;
    };
    page.facts(
        0,
        &[
            &counted(links.len() as u64, "repo", "repos"),
            &counted(project.library_items, "Library item", "Library items"),
        ],
        None,
    );
    let records = &project.records;
    if !records.is_empty() {
        page.heading("Decisions and results");
        let rows: Vec<Vec<Cell>> = records
            .iter()
            .take(RECORDS)
            .map(|record| {
                vec![
                    cell(if record.replaced_by.is_some() {
                        format!("Earlier: {}", record.title)
                    } else {
                        record.title.clone()
                    }),
                    cell(&record.kind).quiet(),
                    cell(when(page, record.recorded_at)).quiet(),
                    cell(record.attribution.label()).quiet(),
                ]
            })
            .collect();
        page.table(
            2,
            &[
                column("").gives_way_to(30),
                column("").optional(),
                column("").optional(),
                column("").optional(),
            ],
            &rows,
        );
        let older = records.len().saturating_sub(RECORDS);
        page.line(
            2,
            &[cell(if older > 0 {
                format!("Add --json for the reasons, and {older} older ones.")
            } else {
                "Add --json for the reasons.".into()
            })
            .quiet()],
        );
    }
    let open: Vec<_> = project.problems.iter().filter(|p| p.is_open()).collect();
    if !open.is_empty() {
        page.heading("Open problems");
        for problem in open {
            brief(page, problem);
        }
    }
    if project.more_problems > 0 || !project.problems.is_empty() {
        page.hint(
            "See every problem with",
            format!("fleetfrog problems list {name}"),
        );
    }
    repos(page, links);
    references(page, &project.references);
    if links.is_empty() {
        add_a_repo(page, &project.name);
    }
}

fn status(answer: &Value) -> Option<&str> {
    answer["status"].as_str()
}

fn receipt(page: &mut Page, answer: &Value, done: String) -> Option<()> {
    match status(answer)? {
        "Saved" | "Recorded" => page.title(done),
        "Unchanged" => page.title("Nothing needed to change."),
        "CatchingUp" => {
            page.title(done);
            page.note("The hub is still catching up, so it can take a moment to appear.");
        }
        _ => return None,
    }
    Some(())
}

fn add_a_repo(page: &mut Page, project: &str) {
    page.hint(
        "Add a repo with",
        format!("fleetfrog projects link {} <repo>", shell_word(project)),
    );
    page.hint("See your repos with", "fleetfrog repos");
}

pub fn created(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let name = typed(input, "name");
    receipt(page, answer, format!("Created {name}."))?;
    add_a_repo(page, name);
    Some(())
}

pub fn ordered(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    receipt(page, answer, "Saved the service order.".to_string())
}

pub fn renamed(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    receipt(
        page,
        answer,
        format!("Renamed to {}.", typed(input, "name")),
    )
}

pub fn recorded(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    receipt(page, answer, format!("Saved the {}.", typed(input, "kind")))
}

fn subject(input: &Value) -> &str {
    input["label"]
        .as_str()
        .unwrap_or_else(|| repo_name(typed(input, "key")))
}

pub fn added(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    receipt(page, answer, format!("Added {}.", subject(input)))
}

pub fn changed(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    receipt(page, answer, format!("Updated {}.", subject(input)))
}

pub fn removed(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let link = repo_name(typed(input, "linkId"));
    receipt(
        page,
        answer,
        format!("Removed {link} from the project. Nothing else was deleted."),
    )
}

pub fn heading(page: &mut Page, project: &str) {
    page.gap();
    page.line(0, &[cell(project).tone(Tone::Accent)]);
}
