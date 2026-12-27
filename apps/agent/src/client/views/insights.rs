use super::super::page::{Cell, Page, cell, column, one_line};
use super::super::terminal::Tone;
use super::super::values::{count, counted, duration, percent};
use super::usage::{group_name, heading, period};
use super::{agent_name, more as more_pages, note_more, read, typed, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Calls {
    from: String,
    to: String,
    total: CallCounts,
    groups: Vec<CallGroup>,
    more: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CallCounts {
    calls: u64,
    failed: u64,
    timed_out: u64,
    denied: u64,
    unknown: u64,
    cancelled: u64,
    repeated: u64,
    failure_rate: Option<f64>,
}

#[derive(Deserialize)]
struct CallGroup {
    id: Option<String>,
    name: Option<String>,
    #[serde(flatten)]
    counts: CallCounts,
    #[serde(default)]
    parts: Vec<CallGroup>,
    #[serde(default)]
    more: u64,
}

#[derive(Deserialize)]
struct Turns {
    from: String,
    to: String,
    total: TurnCounts,
    groups: Vec<TurnGroup>,
    more: u64,
}

#[derive(Deserialize)]
struct TurnCounts {
    turns: u64,
    finished: u64,
    failed: u64,
    interrupted: u64,
    compactions: Option<Compactions>,
}

#[derive(Deserialize)]
struct Compactions {
    count: u64,
}

#[derive(Deserialize)]
struct TurnGroup {
    id: Option<String>,
    name: Option<String>,
    #[serde(flatten)]
    counts: TurnCounts,
    #[serde(default)]
    parts: Vec<TurnGroup>,
    #[serde(default)]
    more: u64,
}

pub fn reason(id: &str) -> String {
    match id {
        "missing-command" => "Command not found",
        "wrong-path" => "Wrong path",
        "no-access" => "No access",
        "refused" => "Refused",
        "timed-out" => "Timed out",
        "cancelled" => "Cancelled",
        "network" => "Network",
        "wrong-arguments" => "Wrong arguments",
        "edit-mismatch" => "Edit didn't match",
        "failed-tests" => "Failed tests",
        "failed-check" => "Failed check",
        "script-error" => "Script error",
        "nothing-found" => "Nothing found",
        other => other,
    }
    .into()
}

fn number(value: u64) -> Cell {
    if value == 0 {
        cell("")
    } else {
        cell(count(value))
    }
}

fn failures(value: u64) -> Cell {
    number(value).tone(Tone::Bad)
}

fn nested(name: String, depth: usize) -> Cell {
    if depth > 0 {
        cell(format!("└ {name}")).quiet()
    } else {
        cell(name)
    }
}

fn refusal_rate(counts: &CallCounts) -> Option<String> {
    let known = counts.calls.saturating_sub(counts.unknown);
    counts
        .failure_rate
        .filter(|_| known > 0)
        .map(|_| percent(counts.denied as f64 / known as f64))
}

fn call_row(group: &CallGroup, by: &str, depth: usize) -> Vec<Cell> {
    let counts = &group.counts;
    vec![
        nested(
            group_name(by, group.id.as_deref(), group.name.as_deref()),
            depth,
        ),
        cell(count(counts.calls)),
        failures(counts.failed),
        cell(
            counts
                .failure_rate
                .filter(|_| counts.failed > 0)
                .map(percent)
                .unwrap_or_default(),
        ),
        number(counts.timed_out),
        refusal_rate(counts)
            .map(|rate| cell(format!("{} ({rate})", counts.denied)))
            .unwrap_or_else(|| number(counts.denied)),
        number(counts.cancelled),
        number(counts.repeated),
    ]
}

fn turn_row(group: &TurnGroup, by: &str, depth: usize) -> Vec<Cell> {
    let counts = &group.counts;
    vec![
        nested(
            group_name(by, group.id.as_deref(), group.name.as_deref()),
            depth,
        ),
        cell(count(counts.turns)),
        cell(count(counts.finished)),
        failures(counts.failed),
        number(counts.interrupted),
        number(counts.compactions.as_ref().map_or(0, |c| c.count)),
    ]
}

fn nested_more(more: u64, columns: usize) -> Option<Vec<Cell>> {
    (more > 0).then(|| {
        let mut row = vec![nested(format!("{} more", count(more)), 1)];
        row.resize(columns, cell(""));
        row
    })
}

fn note_nested(page: &mut Page, mut left_out: impl Iterator<Item = u64>) {
    if left_out.any(|more| more > 0) {
        page.note("Narrow the dates or add filters to see the rest of a group.");
    }
}

pub fn show(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let turns = answer["count"] == "turns";
    let by = match typed(input, "by") {
        "" if turns => "agent",
        "" => "tool",
        by => by,
    };
    let split = typed(input, "split");
    if turns {
        let Turns {
            from,
            to,
            total,
            groups,
            more,
        } = read(answer)?;
        let dates = period(&from, &to);
        if groups.is_empty() {
            page.title(format!("No agent turns from {dates}."));
            return Some(());
        }
        page.title(format!(
            "{} from {dates}",
            counted(total.turns, "agent turn", "agent turns")
        ));
        page.gap();
        let rows: Vec<Vec<Cell>> = groups
            .iter()
            .flat_map(|group| {
                std::iter::once(turn_row(group, by, 0))
                    .chain(group.parts.iter().map(|part| turn_row(part, split, 1)))
                    .chain(nested_more(group.more, 6))
            })
            .collect();
        page.table(
            0,
            &[
                column(heading(by)).shrinks_to(14),
                column("TURNS").right(),
                column("FINISHED").right(),
                column("FAILED").right(),
                column("INTERRUPTED").right().optional(),
                column("COMPACTIONS").right().optional(),
            ],
            &rows,
        );
        note_more(page, "insights-show", groups.len(), more);
        note_nested(page, groups.iter().map(|group| group.more));
        return Some(());
    }
    let Calls {
        from,
        to,
        total,
        groups,
        more,
    } = read(answer)?;
    let dates = period(&from, &to);
    if groups.is_empty() {
        page.title(format!("No tool calls from {dates}."));
        page.note("Choose other dates with --from and --to, written like 2026-01-31.");
        return Some(());
    }
    page.title(format!(
        "{} from {dates}, {} failed",
        counted(total.calls, "tool call", "tool calls"),
        count(total.failed)
    ));
    if let Some(rate) = refusal_rate(&total) {
        page.note(format!("Refusal rate {rate}"));
    }
    page.gap();
    let rows: Vec<Vec<Cell>> = groups
        .iter()
        .flat_map(|group| {
            std::iter::once(call_row(group, by, 0))
                .chain(group.parts.iter().map(|part| call_row(part, split, 1)))
                .chain(nested_more(group.more, 8))
        })
        .collect();
    page.table(
        0,
        &[
            column(heading(by)).shrinks_to(14),
            column("CALLS").right(),
            column("FAILED").right(),
            column("RATE").right(),
            column("TIMED OUT").right().optional(),
            column("DENIED").right().optional(),
            column("CANCELLED").right().optional(),
            column("REPEATED").right().optional(),
        ],
        &rows,
    );
    note_more(page, "insights-show", groups.len(), more);
    note_nested(page, groups.iter().map(|group| group.more));
    if total.failed > 0 {
        page.hint("See what went wrong with", "fleetfrog insights failures");
    }
    Some(())
}

#[derive(Deserialize)]
struct Failures {
    calls: Vec<Failure>,
    reasons: Option<Vec<Reason>>,
    before: Option<String>,
    from: String,
    to: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Failure {
    session: String,
    agent: String,
    project_name: Option<String>,
    ordinal: u64,
    at: Option<Utc>,
    tool: Option<String>,
    input: String,
    outcome: String,
    duration_ms: Option<f64>,
    output: Option<String>,
    error: Option<String>,
    reason: Option<String>,
}

#[derive(Deserialize)]
struct Reason {
    calls: u64,
    reason: Option<String>,
}

pub fn failures_list(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let failures: Failures = read(answer)?;
    let dates = period(&failures.from, &failures.to);
    if failures.calls.is_empty() {
        page.title(format!("No failed tool calls from {dates}."));
        return Some(());
    }
    if let Some(reasons) = &failures.reasons {
        let total: u64 = reasons.iter().map(|reason| reason.calls).sum();
        page.title(format!(
            "{} from {dates}",
            counted(total, "failed tool call", "failed tool calls")
        ));
        let parts: Vec<String> = reasons
            .iter()
            .map(|group| {
                let name = group.reason.as_deref().map_or("Other".into(), reason);
                format!("{name} {}", group.calls)
            })
            .collect();
        page.facts(
            0,
            &parts.iter().map(String::as_str).collect::<Vec<_>>(),
            None,
        );
    }
    for failure in &failures.calls {
        page.gap();
        let tool = failure.tool.as_deref().unwrap_or("Tool");
        page.line(
            0,
            &[
                cell(tool.rsplit("__").next().unwrap_or(tool)).strong(),
                cell(&failure.input),
            ],
        );
        let said = failure
            .error
            .as_deref()
            .or(failure.output.as_deref())
            .unwrap_or_default();
        if !one_line(said).trim().is_empty() {
            page.prose(2, Tone::Plain, said.trim(), Some(3));
        }
        let why = failure.reason.as_deref().map_or_else(
            || match failure.outcome.as_str() {
                "failed" => String::new(),
                other => reason(other),
            },
            reason,
        );
        let elapsed = failure.duration_ms.map(duration).unwrap_or_default();
        page.facts(
            2,
            &[
                &why,
                &elapsed,
                &when(page, failure.at),
                failure.project_name.as_deref().unwrap_or_default(),
                agent_name(&failure.agent),
            ],
            Some(&format!("{} --from {}", failure.session, failure.ordinal)),
        );
    }
    let first = &failures.calls[0];
    page.hint(
        "See one in its conversation with",
        format!(
            "fleetfrog sessions show {} --from {}",
            first.session, first.ordinal
        ),
    );
    more_pages(page, failures.before.as_deref());
    Some(())
}
