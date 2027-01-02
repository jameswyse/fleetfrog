use super::super::page::{Cell, Page, cell, clean, column, one_line, width};
use super::super::terminal::Tone;
use super::super::values::{count, counted, dollars, duration, percent, tokens};
use super::{agent_name, more, read, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

const RESULT_LINES: usize = 3;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sessions {
    sessions: Vec<Session>,
    before: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    session: String,
    title: Option<String>,
    tool: String,
    project_name: Option<String>,
    machine_name: Option<String>,
    started_at: Option<Utc>,
    active_at: Option<Utc>,
    #[serde(default)]
    incomplete: bool,
    #[serde(default)]
    ended_short: bool,
}

#[derive(Deserialize)]
struct Hits {
    hits: Vec<Hit>,
    before: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hit {
    session: String,
    title: Option<String>,
    tool: String,
    kind: String,
    snippet: String,
    word: Option<String>,
    ordinal: u64,
    project_name: Option<String>,
    at: Option<Utc>,
}

fn title(title: &Option<String>) -> &str {
    title.as_deref().unwrap_or("Untitled session")
}

fn suggest_search(page: &mut Page, input: &Value) {
    if input.as_object().is_some_and(|args| {
        args.keys().any(|key| {
            !matches!(
                key.as_str(),
                "text" | "limit" | "before" | "order" | "timeZone" | "counts" | "lastCommand"
            )
        })
    }) {
        page.note("Try removing filters that could hide a match.");
    }
    page.note("Try two more short phrases, changing the verb or name. Stop after three in total.");
}

fn unfinished(page: &mut Page, before: Option<&str>) {
    page.title("Nothing found so far. Older sessions haven't been searched yet.");
    more(page, before);
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Sessions { sessions, before } = read(answer)?;
    if let Some(counts) = answer.get("counts") {
        if let Some(groups) = counts.as_array() {
            page.title("Sessions by project, machine and agent");
            for group in groups {
                page.facts(
                    2,
                    &[
                        &counted(group["sessions"].as_u64()?, "session", "sessions"),
                        group["projectName"]
                            .as_str()
                            .or_else(|| group["project"].as_str())
                            .unwrap_or("Unassigned"),
                        group["machineName"]
                            .as_str()
                            .or_else(|| group["machine"].as_str())?,
                        agent_name(group["tool"].as_str()?),
                    ],
                    None,
                );
            }
            page.gap();
        } else {
            page.note("Counts aren't available for this search.");
        }
    }
    if let Some(command) = answer.get("lastCommand") {
        page.title("Last successful command (preview)");
        page.prose(
            2,
            Tone::Plain,
            &one_line(command["summary"].as_str()?),
            None,
        );
        page.hint("See the full command at", command["link"].as_str()?);
        page.gap();
    }
    let Some(first) = sessions.first() else {
        if before.is_some() {
            unfinished(page, before.as_deref());
        } else if input.as_object().is_some_and(|input| !input.is_empty()) {
            page.title("No sessions match.");
            if input.get("text").is_some() {
                suggest_search(page, input);
            } else {
                page.note("Try fewer filters.");
            }
        } else {
            page.title("No sessions yet.");
            page.note("FleetFrog collects them from each machine that sends its sessions.");
            page.hint("Check a machine with", "fleetfrog machines show <machine>");
        }
        return Some(());
    };
    for session in &sessions {
        let date = if input["order"] == "active" {
            session.active_at
        } else {
            session.started_at
        };
        page.line(0, &[cell(title(&session.title)).strong()]);
        page.facts(
            2,
            &[
                &when(page, date),
                session.project_name.as_deref().unwrap_or_default(),
                agent_name(&session.tool),
                session.machine_name.as_deref().unwrap_or_default(),
                match (session.ended_short, session.incomplete) {
                    (true, _) => "ended short",
                    (false, true) => "incomplete",
                    (false, false) => "",
                },
            ],
            Some(&session.session),
        );
    }
    page.hint(
        "Read one with",
        format!("fleetfrog sessions show {}", first.session),
    );
    more(page, before.as_deref());
    Some(())
}

pub fn search(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let Hits { hits, before } = read(answer)?;
    let Some(first) = hits.first() else {
        if before.is_some() {
            unfinished(page, before.as_deref());
            return Some(());
        }
        page.title("No conversation mentions that.");
        suggest_search(page, input);
        return Some(());
    };
    let text = typed(input, "text");
    let widest = hits
        .iter()
        .map(|hit| hit.ordinal.to_string().len())
        .max()
        .unwrap_or(0);
    let mut last = "";
    for hit in &hits {
        if hit.session != last {
            page.line(0, &[cell(title(&hit.title)).strong()]);
            page.facts(
                2,
                &[
                    &when(page, hit.at),
                    hit.project_name.as_deref().unwrap_or_default(),
                    agent_name(&hit.tool),
                ],
                Some(&hit.session),
            );
            last = &hit.session;
        }
        let who = match hit.kind.as_str() {
            "user" => "You: ",
            "assistant" => "",
            "call" => "Ran: ",
            "result" => "Output: ",
            _ => "",
        };
        let snippet = if hit.kind == "call" {
            call_summary(&hit.snippet)
        } else {
            one_line(&hit.snippet)
        };
        let words = hit.word.as_deref().unwrap_or(text).to_lowercase();
        let snippet = around(&snippet, &words, page.screen.width);
        page.line(
            4,
            &[
                cell(format!("{:>widest$}", hit.ordinal)).quiet(),
                cell(format!("{who}{snippet}")),
            ],
        );
    }
    page.hint(
        "Read on from a match with",
        format!(
            "fleetfrog sessions show {} --from {}",
            first.session, first.ordinal
        ),
    );
    more(page, before.as_deref());
    Some(())
}

fn around(snippet: &str, words: &str, screen: usize) -> String {
    let room = screen.saturating_sub(12);
    let lower = snippet.to_lowercase();
    let at = lower.find(words).unwrap_or(0);
    if width(snippet) <= room || at < room / 2 || lower.len() != snippet.len() {
        return snippet.to_owned();
    }
    let start = snippet[..at]
        .char_indices()
        .rev()
        .take(room / 3)
        .last()
        .map_or(at, |(start, _)| start);
    let start = snippet[start..at]
        .find(' ')
        .map_or(start, |space| start + space + 1);
    format!("…{}", &snippet[start..])
}

#[derive(Deserialize)]
struct Transcript {
    session: Shown,
    events: Vec<Numbered>,
    from: Option<u64>,
    usage: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    title: Option<String>,
    tool: String,
    events: u64,
    latest: Option<String>,
    started_by: Option<Starter>,
}

#[derive(Deserialize)]
struct Starter {
    title: Option<String>,
}

#[derive(Deserialize)]
struct Numbered {
    ordinal: u64,
    event: Event,
    next: Option<u64>,
}

#[derive(Deserialize)]
struct Event {
    kind: String,
    at: Option<Utc>,
    name: Option<String>,
    body: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Spent {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
}

impl Spent {
    fn total(&self) -> f64 {
        self.input + self.output + self.cache_read + self.cache_write
    }
}

fn call_summary(body: &str) -> String {
    let Ok(Value::Object(input)) = serde_json::from_str::<Value>(body) else {
        return one_line(body);
    };
    [
        "command",
        "cmd",
        "file_path",
        "path",
        "pattern",
        "query",
        "url",
        "description",
        "prompt",
    ]
    .iter()
    .find_map(|key| input.get(*key)?.as_str())
    .or_else(|| input.values().find_map(Value::as_str))
    .map(one_line)
    .unwrap_or_default()
}

pub fn show(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let shown: Transcript = read(answer)?;
    let id = typed(input, "session");
    let agent = agent_name(&shown.session.tool);
    let most = input["offset"].is_null().then_some(RESULT_LINES);
    page.title(title(&shown.session.title));
    let started = shown
        .events
        .iter()
        .find_map(|entry| entry.event.at)
        .map(|at| format!("{} {}", page.screen.date(at), page.screen.clock(at)));
    let spent = shown
        .usage
        .as_ref()
        .and_then(read::<Spent>)
        .map(|usage| format!("{} tokens", tokens(usage.total())))
        .unwrap_or_default();
    let folder = shown
        .events
        .iter()
        .find(|entry| entry.event.kind == "session")
        .and_then(|entry| entry.event.body.as_deref());
    page.facts(
        0,
        &[
            agent,
            started.as_deref().unwrap_or_default(),
            &spent,
            folder.unwrap_or_default(),
        ],
        None,
    );
    if let Some(starter) = &shown.session.started_by {
        page.facts(
            0,
            &[&format!(
                "Started by the session “{}”",
                title(&starter.title)
            )],
            None,
        );
    }
    if let Some(latest) = &shown.session.latest {
        page.hint(
            "This is an earlier copy. See the latest with",
            format!("fleetfrog sessions show {latest}"),
        );
    }
    for Numbered {
        ordinal,
        event,
        next,
    } in &shown.events
    {
        let body = event.body.as_deref().unwrap_or_default();
        match event.kind.as_str() {
            "user" | "assistant" => {
                page.gap();
                let who = if event.kind == "user" { "You" } else { agent };
                let clock = event.at.map(|at| page.screen.clock(at)).unwrap_or_default();
                page.line(0, &[cell(who).tone(Tone::Accent), cell(clock).quiet()]);
                page.prose(0, Tone::Plain, body, None);
            }
            "call" => {
                page.gap();
                let name = event.name.as_deref().unwrap_or("tool");
                page.line(
                    2,
                    &[
                        cell(name.rsplit("__").next().unwrap_or(name)).strong(),
                        cell(call_summary(body)),
                    ],
                );
            }
            "result" if !clean(body).trim().is_empty() => {
                let left_out = page.prose(4, Tone::Quiet, body.trim_matches('\n'), most);
                if left_out > 0 {
                    page.line(
                        4,
                        &[cell(format!(
                            "{} more {}: --from {ordinal} --offset 0 --limit 1",
                            count(left_out as u64),
                            if left_out == 1 { "line" } else { "lines" }
                        ))
                        .quiet()],
                    );
                }
            }
            "compaction" => page.note("The conversation was summarised here to free up context."),
            "gap" => page.note("Some of the conversation is missing here."),
            "notice" => page.note(body),
            _ => {}
        }
        if let Some(next) = next {
            page.hint(
                "This one is longer. Read on with",
                format!("fleetfrog sessions show {id} --from {ordinal} --offset {next}"),
            );
        }
    }
    if let Some(from) = shown.from {
        page.hint(
            &format!(
                "There's more: entry {} of {}. Read on with",
                count(from),
                count(shown.session.events)
            ),
            format!("fleetfrog sessions show {id} --from {from}"),
        );
    }
    Some(())
}

#[derive(Deserialize)]
struct Timeline {
    total: Option<Totals>,
    prompts: Option<Vec<Prompt>>,
    after: Option<u64>,
    prompt: Option<Steps>,
}

#[derive(Deserialize)]
struct Totals {
    prompts: u64,
    cost: Option<f64>,
    tokens: Option<Spent>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Prompt {
    ordinal: u64,
    text: Option<String>,
    started_at: Option<Utc>,
    duration_ms: Option<f64>,
    cost: Option<f64>,
    started_count: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Steps {
    machine_usage: Option<MachineUsage>,
    started_at: Option<Utc>,
    duration_ms: Option<f64>,
    time: Option<Times>,
    cost: Option<Known>,
    runs: Vec<Run>,
    steps: Vec<Step>,
    after: Option<u64>,
}

#[derive(Deserialize)]
struct MachineUsage {
    cpu: Option<Readings>,
    memory: Option<Readings>,
    gpu: Option<Readings>,
}

#[derive(Deserialize)]
struct Readings {
    average: f64,
    peak: f64,
    readings: u64,
}

#[derive(Deserialize)]
struct Known {
    known: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Times {
    model_ms: f64,
    tools_ms: f64,
    subagents_ms: f64,
    person_ms: f64,
    other_ms: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    session: String,
    title: Option<String>,
    parent: Option<String>,
    duration_ms: Option<f64>,
    cost: Option<Known>,
    steps: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    session: Option<String>,
    kind: String,
    name: Option<String>,
    summary: Option<String>,
    failure: Option<Value>,
    start_ms: Option<f64>,
    duration_ms: Option<f64>,
}

fn took(millis: Option<f64>) -> String {
    millis.map(duration).unwrap_or_default()
}

fn cost(cost: Option<f64>) -> String {
    cost.map(dollars).unwrap_or_default()
}

fn ordered(input: &Value) -> String {
    match typed(input, "order") {
        "" => String::new(),
        order => format!(" --order {order}"),
    }
}

pub fn timeline(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let timeline: Timeline = read(answer)?;
    let id = typed(input, "session");
    if let Some(prompt) = timeline.prompt {
        return steps(page, prompt, input);
    }
    let prompts = timeline.prompts?;
    if prompts.is_empty() {
        page.title("No prompts in this session.");
        return Some(());
    }
    if let Some(total) = &timeline.total {
        let spent = total.tokens.as_ref().map(Spent::total);
        page.facts(
            0,
            &[
                &counted(total.prompts, "prompt", "prompts"),
                match typed(input, "order") {
                    "" | "cost" if prompts.len() > 1 => "costliest first",
                    _ => "",
                },
                &cost(total.cost),
                &spent
                    .map(|spent| format!("{} tokens", tokens(spent)))
                    .unwrap_or_default(),
            ],
            None,
        );
        page.gap();
    }
    let rows: Vec<Vec<Cell>> = prompts
        .iter()
        .map(|prompt| {
            vec![
                cell(prompt.ordinal.to_string()).quiet(),
                cell(prompt.text.as_deref().unwrap_or("Not shown")),
                cell(took(prompt.duration_ms)),
                cell(cost(prompt.cost)),
                cell(if prompt.started_count > 0 {
                    count(prompt.started_count)
                } else {
                    String::new()
                }),
                cell(when(page, prompt.started_at)).quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("#").right(),
            column("PROMPT").gives_way_to(30),
            column("TOOK").right(),
            column("COST").right(),
            column("SUBAGENTS").right().optional(),
            column("STARTED").optional(),
        ],
        &rows,
    );
    page.hint(
        "See the steps in one with",
        format!(
            "fleetfrog sessions timeline {id} --prompt {}",
            prompts[0].ordinal
        ),
    );
    if let Some(after) = timeline.after {
        page.hint(
            "There are more. See the next ones with",
            format!(
                "fleetfrog sessions timeline {id}{} --after {after}",
                ordered(input)
            ),
        );
    }
    Some(())
}

fn steps(page: &mut Page, prompt: Steps, input: &Value) -> Option<()> {
    let id = typed(input, "session");
    let number = input["prompt"].as_u64()?;
    page.facts(
        0,
        &[
            &took(prompt.duration_ms),
            &cost(prompt.cost.and_then(|cost| cost.known)),
            &when(page, prompt.started_at),
        ],
        None,
    );
    if let Some(time) = &prompt.time {
        let parts: Vec<String> = [
            (time.model_ms, "model"),
            (time.tools_ms, "tools"),
            (time.subagents_ms, "subagents"),
            (time.person_ms, "waiting for you"),
            (time.other_ms, "other"),
        ]
        .iter()
        .filter(|(millis, _)| *millis >= 1000.0)
        .map(|(millis, name)| format!("{name} {}", duration(*millis)))
        .collect();
        page.facts(
            0,
            &parts.iter().map(String::as_str).collect::<Vec<_>>(),
            None,
        );
    }
    if let Some(usage) = prompt.machine_usage {
        for (name, readings) in [
            ("CPU", usage.cpu),
            ("memory", usage.memory),
            ("GPU", usage.gpu),
        ] {
            if let Some(values) = readings {
                let average = percent(values.average);
                let detail = if values.readings == 1 {
                    format!("Machine {name} {average}")
                } else {
                    format!(
                        "Machine {name} {average} average, {} peak",
                        percent(values.peak)
                    )
                };
                page.facts(
                    0,
                    &[&detail, &counted(values.readings, "reading", "readings")],
                    None,
                );
            }
        }
    }
    let subagents: Vec<_> = prompt
        .runs
        .iter()
        .filter(|run| run.parent.is_some())
        .collect();
    if !subagents.is_empty() {
        page.heading("Subagents");
        for run in subagents {
            page.line(2, &[cell(title(&run.title))]);
            page.facts(
                4,
                &[
                    &took(run.duration_ms),
                    &cost(run.cost.as_ref().and_then(|cost| cost.known)),
                    &counted(run.steps, "step", "steps"),
                ],
                Some(&run.session),
            );
        }
    }
    page.heading(match typed(input, "order") {
        "" | "duration" => "Steps, longest first",
        "cost" => "Steps, costliest first",
        "tokens" => "Steps, most tokens first",
        _ => "Steps",
    });
    let rows: Vec<Vec<Cell>> = prompt
        .steps
        .iter()
        .map(|step| {
            let name = match step.kind.as_str() {
                "reply" => "Reply",
                "compaction" => "Compaction",
                _ => step.name.as_deref().unwrap_or("Tool"),
            };
            let name = cell(name.rsplit("__").next().unwrap_or(name));
            let failed = step
                .failure
                .as_ref()
                .is_some_and(|failure| !failure.is_null());
            let summary = step.summary.as_deref().unwrap_or_default();
            let summary = match step.session.as_deref() {
                Some(session) if session != id && summary.is_empty() => "by a subagent".into(),
                Some(session) if session != id => format!("subagent: {summary}"),
                _ => summary.to_owned(),
            };
            vec![
                cell(format!("+{}", took(step.start_ms.or(Some(0.0))))).quiet(),
                if step.kind == "tool" {
                    name.strong()
                } else {
                    name
                },
                cell(if failed { "failed" } else { "" }).tone(Tone::Bad),
                cell(summary),
                cell(took(step.duration_ms)).quiet(),
            ]
        })
        .collect();
    page.table(
        2,
        &[
            column("").right(),
            column("").shrinks_to(12),
            column(""),
            column("").gives_way_to(24),
            column("").right(),
        ],
        &rows,
    );
    if let Some(after) = prompt.after {
        page.hint(
            "There are more steps. See them with",
            format!(
                "fleetfrog sessions timeline {id} --prompt {number}{} --after {after}",
                ordered(input)
            ),
        );
    }
    Some(())
}
