use super::super::page::{Cell, Page, cell, column, one_line, shell_word};
use super::super::terminal::Tone;
use super::super::values::counted;
use super::{read, typed};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Agents {
    hub_version: String,
    machines: Vec<Agent>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Agent {
    machine_id: String,
    name: String,
    agent_version: String,
    update: Update,
    blocked: Option<String>,
}

#[derive(Deserialize)]
struct Update {
    state: String,
    message: Option<String>,
}

impl Agent {
    fn state(&self) -> Cell {
        match self.update.state.as_str() {
            "UpToDate" => cell("up to date").quiet(),
            "Updating" => cell("updating").tone(Tone::Warning),
            "NotBack" => cell("hasn't come back since its update").tone(Tone::Bad),
            "Failed" => cell("last update failed").tone(Tone::Bad),
            _ if self.blocked.is_some() => cell("can't update now").tone(Tone::Warning),
            _ => cell("ready to update"),
        }
    }

    fn is_ready(&self) -> bool {
        self.blocked.is_none()
    }

    fn joins_all(&self) -> bool {
        self.is_ready() && self.update.state != "Failed"
    }
}

fn table(page: &mut Page, agents: &Agents) {
    let rows: Vec<Vec<Cell>> = agents
        .machines
        .iter()
        .map(|agent| {
            vec![
                cell(&agent.name).strong(),
                cell(&agent.agent_version),
                agent.state(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("MACHINE").shrinks_to(10),
            column("AGENT"),
            column("STATUS").shrinks_to(16),
        ],
        &rows,
    );
    for agent in &agents.machines {
        let blocked = agent
            .blocked
            .as_deref()
            .filter(|_| agent.update.state != "UpToDate");
        for why in [agent.update.message.as_deref(), blocked]
            .into_iter()
            .flatten()
        {
            page.gap();
            page.prose(
                0,
                Tone::Plain,
                &format!("{}: {}", agent.name, one_line(why)),
                None,
            );
        }
    }
}

pub fn list(page: &mut Page, current: &Value, input: &Value) -> Option<()> {
    let agents: Agents = read(current)?;
    if agents.machines.is_empty() {
        page.title(format!(
            "Every agent is up to date with the hub, {}.",
            agents.hub_version
        ));
        return Some(());
    }
    page.title(format!("The hub is on {}", agents.hub_version));
    page.gap();
    table(page, &agents);
    let update = |target: &str| {
        format!(
            "fleetfrog actions run update-agent --target {}",
            shell_word(target)
        )
    };
    let target = typed(input, "target");
    if target != "all" {
        if agents.machines.iter().any(Agent::is_ready) {
            page.hint("Update and restart it with", update(target));
        }
        return Some(());
    }
    if agents.machines.iter().any(Agent::joins_all) {
        page.hint("Update and restart each one with", update(target));
    }
    if let Some(failed) = agents
        .machines
        .iter()
        .find(|agent| agent.is_ready() && !agent.joins_all())
    {
        page.hint(
            &format!("Try {} again with", one_line(&failed.name)),
            update(&failed.machine_id),
        );
    }
    Some(())
}

pub fn review(page: &mut Page, current: &Value, change: &Value) -> Option<String> {
    let mut agents: Agents = read(current)?;
    let chosen = change["machineIds"].as_array();
    agents.machines.retain(|agent| match chosen {
        Some(ids) => ids.iter().any(|id| *id == agent.machine_id),
        None => true,
    });
    let everything = change["target"] == "all" && chosen.is_none();
    let ready = agents
        .machines
        .iter()
        .filter(|agent| {
            if everything {
                agent.joins_all()
            } else {
                agent.is_ready()
            }
        })
        .count() as u64;
    table(page, &agents);
    page.gap();
    Some(format!(
        "Update {} to {}? Each one restarts.",
        counted(ready, "agent", "agents"),
        agents.hub_version
    ))
}

pub fn started(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    #[derive(Deserialize)]
    struct Started {
        version: String,
        restarting: Vec<Machine>,
        skipped: Vec<Machine>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Machine {
        machine_id: String,
        name: Option<String>,
        skipped: Option<String>,
    }
    let started: Started = read(&answer["result"])?;
    let name = |machine: &Machine| machine.name.clone().unwrap_or(machine.machine_id.clone());
    page.title(format!("Updating to {}:", started.version));
    for machine in &started.restarting {
        page.line(2, &[cell(name(machine))]);
    }
    if !started.skipped.is_empty() {
        page.heading("Skipped");
        for machine in &started.skipped {
            let why = machine.skipped.as_deref().unwrap_or_default();
            page.prose(
                2,
                Tone::Warning,
                &one_line(&format!("{}: {why}", name(machine))),
                None,
            );
        }
    }
    page.note("Each one restarts and reconnects.");
    page.hint(
        "Check with",
        format!(
            "fleetfrog actions update-agent --target {}",
            shell_word(typed(input, "target"))
        ),
    );
    Some(())
}
