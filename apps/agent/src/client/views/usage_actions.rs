use super::super::page::{Cell, Page, cell, column};
use super::super::values::dollars;
use super::{read, usage};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Totals {
    minutes: f64,
    gross_amount: f64,
    discount_amount: f64,
    net_amount: f64,
}

#[derive(Deserialize)]
struct Report {
    from: String,
    to: String,
    partial: bool,
    #[serde(flatten)]
    totals: Totals,
    repositories: Vec<Repo>,
    days: Vec<Line>,
}

#[derive(Deserialize)]
struct Repo {
    repository: String,
    #[serde(flatten)]
    totals: Totals,
    runners: Vec<Line>,
}

#[derive(Deserialize)]
struct Line {
    #[serde(alias = "day", alias = "sku")]
    label: String,
    #[serde(flatten)]
    totals: Totals,
}

fn row(name: &str, totals: &Totals) -> Vec<Cell> {
    vec![
        cell(name),
        cell(totals.minutes.to_string()),
        cell(dollars(totals.gross_amount)),
        cell(dollars(totals.discount_amount)),
        cell(dollars(totals.net_amount)).strong(),
    ]
}

fn table(page: &mut Page, label: &'static str, rows: &[Vec<Cell>]) {
    page.table(
        0,
        &[
            column(label).gives_way_to(20),
            column("MIN").right(),
            column("BEFORE DISCOUNTS").right(),
            column("DISCOUNTS").right(),
            column("COST").right(),
        ],
        rows,
    );
}

pub fn show(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let report: Report = read(answer)?;
    page.title(format!(
        "{} for GitHub Actions runners, {} UTC",
        dollars(report.totals.net_amount),
        usage::period(&report.from, &report.to)
    ));
    if report.partial {
        page.note("Some figures may be missing or out of date.");
    }
    let mut rows = Vec::new();
    for repo in report.repositories {
        rows.push(row(&repo.repository, &repo.totals));
        for runner in repo.runners {
            rows.push(row(&format!("  {}", runner.label), &runner.totals));
        }
    }
    rows.push(row("Total", &report.totals));
    table(page, "REPO / RUNNER", &rows);
    let days: Vec<_> = report
        .days
        .iter()
        .map(|day| row(&page.screen.day(&day.label), &day.totals))
        .collect();
    table(page, "DAY", &days);
    Some(())
}
