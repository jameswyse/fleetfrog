use super::super::page::{Cell, Page, cell, column};
use super::super::values::{bar, count, counted, day, dollars, percent, tokens};
use super::{agent_name, read, repo_name, typed};
use serde::{Deserialize, Deserializer};
use serde_json::Value;

const SESSIONS: usize = 5;
const BAR: usize = 16;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    from: String,
    to: String,
    total: Option<Group>,
    groups: Vec<Group>,
    series: Option<Vec<Point>>,
    #[serde(default)]
    top_sessions: Vec<Session>,
    claude_usage_may_be_incomplete_before: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    id: Option<String>,
    name: Option<String>,
    cost: Option<f64>,
    extra_for_fast: Option<f64>,
    cache_hit_rate: Option<f64>,
    #[serde(deserialize_with = "or_zero")]
    input: f64,
    #[serde(deserialize_with = "or_zero")]
    output: f64,
    #[serde(deserialize_with = "or_zero")]
    cache_read: f64,
    #[serde(deserialize_with = "or_zero")]
    cache_write: f64,
    sessions: u64,
    unpriced: f64,
}

#[derive(Deserialize)]
struct Point {
    id: Option<String>,
    start: String,
    cost: Option<f64>,
    tokens: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    session: String,
    title: Option<String>,
    cost: Option<f64>,
    project_name: Option<String>,
    agent: String,
}

fn or_zero<'de, D: Deserializer<'de>>(value: D) -> Result<f64, D::Error> {
    Ok(Option::deserialize(value)?.unwrap_or(0.0))
}

impl Group {
    fn hit_rate(&self) -> String {
        self.cache_hit_rate.map_or_else(|| "-".into(), percent)
    }

    fn tokens(&self) -> f64 {
        self.input + self.output + self.cache_read + self.cache_write
    }
}

fn priced(cost: Option<f64>) -> String {
    cost.map_or("no price".into(), dollars)
}

fn breakdown_prices(groups: &[Group], total: f64) -> Vec<String> {
    let mut prices: Vec<_> = groups.iter().map(|group| priced(group.cost)).collect();
    if total < 0.01 {
        return prices;
    }
    let mut remaining = (total * 100.0).round() as usize;
    let mut parts = Vec::new();
    for (index, group) in groups.iter().enumerate() {
        if let Some(cost) = group.cost {
            let cents = cost * 100.0;
            remaining = remaining.saturating_sub(cents.floor() as usize);
            parts.push((index, cents));
        }
    }
    parts.sort_by(|a, b| b.1.fract().total_cmp(&a.1.fract()));
    for (rank, (index, cents)) in parts.into_iter().enumerate() {
        let assigned = cents.floor() + f64::from(rank < remaining);
        if assigned > 0.0 {
            prices[index] = dollars(assigned / 100.0);
        }
    }
    prices
}

pub fn period(from: &str, to: &str) -> String {
    let from = day(from);
    let to = day(to);
    let shared = from
        .rsplit_once(' ')
        .filter(|(_, year)| to.ends_with(year))
        .map(|(short, _)| short.to_owned());
    if from == to {
        to
    } else {
        format!("{} to {to}", shared.unwrap_or(from))
    }
}

pub fn group_name(by: &str, id: Option<&str>, name: Option<&str>) -> String {
    if let Some(name) = name {
        return name.to_owned();
    }
    let missing = match by {
        "model" => "Unknown model",
        "machine" => "Unknown machine",
        "branch" => "No branch",
        "repository" => "No repo",
        "agent" => "Unknown agent",
        "reason" => "Other",
        "program" => "No program",
        _ => "No project",
    };
    match (by, id) {
        (_, None) => missing.into(),
        ("type", Some("input")) => "Input".into(),
        ("type", Some("cacheRead")) => "Cache read".into(),
        ("type", Some("cacheWrite")) => "Cache write".into(),
        ("type", Some("output")) => "Output".into(),
        ("speed", Some("standard")) => "Standard".into(),
        ("speed", Some("fast")) => "Fast".into(),
        ("day", Some(id)) => day(id),
        ("week", Some(id)) => format!("Week of {}", day(id)),
        ("agent", Some(id)) => agent_name(id).into(),
        ("repository", Some(id)) => repo_name(id).into(),
        ("reason", Some(id)) => super::insights::reason(id),
        (_, Some(id)) => id.to_owned(),
    }
}

pub fn heading(by: &str) -> &'static str {
    match by {
        "type" => "TYPE",
        "speed" => "SPEED",
        "model" => "MODEL",
        "machine" => "MACHINE",
        "branch" => "BRANCH",
        "repository" => "REPO",
        "agent" => "AGENT",
        "day" => "DAY",
        "week" => "WEEK",
        "tool" => "TOOL",
        "program" => "PROGRAM",
        "reason" => "REASON",
        "project" => "PROJECT",
        _ => "NAME",
    }
}

pub fn show(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let mut usage: Usage = read(answer)?;
    let by = match typed(input, "by") {
        "" => "project",
        by => by,
    };
    let dates = period(&usage.from, &usage.to);
    let Some(total) = usage.total.filter(|_| !usage.groups.is_empty()) else {
        page.title(format!("No usage from {dates}."));
        page.note("Choose other dates with --from and --to, written like 2026-01-31.");
        return Some(());
    };
    page.title(match total.cost {
        Some(cost) => format!("{} from {dates}", dollars(cost)),
        None => format!("Usage without a price from {dates}"),
    });
    page.facts(
        0,
        &[
            &format!("{} tokens", tokens(total.tokens())),
            &counted(total.sessions, "session", "sessions"),
            &format!("{} cache hit rate", total.hit_rate()),
        ],
        None,
    );
    page.gap();
    let dated = by == "day" || by == "week";
    if dated {
        usage.groups.sort_by(|a, b| a.id.cmp(&b.id));
    } else {
        usage.groups.sort_by(|a, b| {
            let cost = |group: &Group| group.cost.unwrap_or(-1.0);
            cost(b).total_cmp(&cost(a))
        });
    }
    let most = usage
        .groups
        .iter()
        .filter_map(|group| group.cost)
        .fold(0.0, f64::max);
    let prices = match (by, total.cost) {
        ("type" | "speed", Some(cost)) => breakdown_prices(&usage.groups, cost),
        _ => usage
            .groups
            .iter()
            .map(|group| priced(group.cost))
            .collect(),
    };
    let rows: Vec<Vec<Cell>> = usage
        .groups
        .iter()
        .zip(prices)
        .map(|(group, price)| {
            vec![
                cell(match (by, &group.id) {
                    ("day", Some(id)) => page.screen.day(id),
                    (_, id) => group_name(by, id.as_deref(), group.name.as_deref()),
                }),
                cell(price).strong(),
                cell(if group.unpriced > 0.0 && group.cost.is_some() {
                    "some without a price"
                } else {
                    ""
                }),
                cell(tokens(group.tokens())),
                cell(if by == "type" {
                    String::new()
                } else {
                    group.hit_rate()
                }),
                cell(count(group.sessions)),
                cell(match group.cost {
                    Some(cost) if most > 0.0 => bar(cost / most, BAR),
                    _ => String::new(),
                })
                .quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column(heading(by)).gives_way_to(20),
            column("COST").right(),
            column(""),
            column("TOKENS").right(),
            column("CACHE HIT RATE").right().optional(),
            column("SESSIONS").right().optional(),
            column("").optional(),
        ],
        &rows,
    );
    if by == "speed"
        && let Some(fast) = usage
            .groups
            .iter()
            .find(|group| group.id.as_deref() == Some("fast"))
    {
        match fast.extra_for_fast {
            Some(extra) if fast.unpriced > 0.0 => page.note(format!(
                "Priced Fast responses include {} extra over the standard rate.",
                dollars(extra)
            )),
            Some(extra) => page.note(format!(
                "Fast includes {} extra over the standard rate.",
                dollars(extra)
            )),
            None => page.note("No price for Fast responses."),
        }
    }
    if let Some(series) = usage
        .series
        .as_ref()
        .filter(|series| !dated && !series.is_empty())
    {
        page.heading("Over time");
        let rows: Vec<Vec<Cell>> = series
            .iter()
            .map(|point| {
                let group = usage.groups.iter().find(|group| group.id == point.id);
                let name = group.and_then(|group| group.name.as_deref());
                vec![
                    cell(page.screen.day(&point.start)),
                    cell(group_name(by, point.id.as_deref(), name)),
                    cell(priced(point.cost)).strong(),
                    cell(tokens(point.tokens)),
                ]
            })
            .collect();
        page.table(
            0,
            &[
                column("STARTING"),
                column(heading(by)).gives_way_to(20),
                column("COST").right(),
                column("TOKENS").right(),
            ],
            &rows,
        );
    }
    let costly: Vec<_> = usage.top_sessions.iter().take(SESSIONS).collect();
    if !costly.is_empty() {
        page.heading("Sessions that cost the most");
        for session in costly {
            page.line(
                0,
                &[
                    cell(priced(session.cost)).strong(),
                    cell(session.title.as_deref().unwrap_or("Untitled session")),
                ],
            );
            page.facts(
                2,
                &[
                    session.project_name.as_deref().unwrap_or_default(),
                    agent_name(&session.agent),
                ],
                Some(&session.session),
            );
        }
    }
    if let Some(before) = &usage.claude_usage_may_be_incomplete_before {
        page.note(format!(
            "Claude usage before {} may be incomplete.",
            day(before)
        ));
    }
    if by == "project" && !input["by"].is_string() {
        page.note(
            "Group it another way with --by day, model, agent, machine, repository, branch, type or speed.",
        );
    }
    Some(())
}
