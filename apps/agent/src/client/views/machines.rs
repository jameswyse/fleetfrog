use super::super::page::{Cell, Page, cell, column, shell_word};
use super::super::terminal::Tone;
use super::super::values::{bytes, counted, duration, memory, percent};
use super::{agent_name, read, when};
use crate::time::Utc;
use serde::Deserialize;
use serde_json::Value;

const NEARLY_FULL: f64 = 0.9;
const NEARLY_FULL_AT_ANY_SIZE: f64 = 0.97;
const PLENTY_FREE: f64 = 100e9;

#[derive(Deserialize)]
struct Machines {
    machines: Vec<Machine>,
    #[serde(rename = "fleetStats")]
    fleet_stats: Option<FleetStats>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FleetStats {
    machines: u64,
    cpu_cores: Figure,
    memory_bytes: Figure,
    disk_bytes: Figure,
}

#[derive(Deserialize)]
struct Figure {
    machines: u64,
    total: Option<f64>,
}

impl Figure {
    fn describe(&self, machines: u64, format: impl FnOnce(f64) -> String) -> String {
        let Some(total) = self.total else {
            return "–".into();
        };
        let amount = format(total);
        if self.machines == machines {
            amount
        } else {
            format!("{amount} ({}/{machines})", self.machines)
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Machine {
    label: String,
    purpose: Option<String>,
    hostname: Option<String>,
    ssh_name: Option<String>,
    include_in_fleet_stats: Option<bool>,
    agent_version: Option<String>,
    connection: Connection,
    system: Option<System>,
    usage: Option<Usage>,
    coding_agents: Option<Vec<CodingAgent>>,
    features: Option<Features>,
    #[serde(default)]
    links: Vec<Link>,
}

#[derive(Deserialize)]
#[serde(tag = "_tag")]
enum Connection {
    Online {
        since: Option<Utc>,
    },
    Offline {
        #[serde(rename = "lastSeenAt")]
        seen: Option<Utc>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct System {
    os: Option<String>,
    cpu: Option<Cpu>,
    memory_bytes: Option<f64>,
    booted_at: Option<Utc>,
    model: Option<Model>,
}

#[derive(Deserialize)]
struct Cpu {
    model: Option<String>,
    cores: Option<u64>,
}

#[derive(Deserialize)]
struct Model {
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    cpu_used_share: Option<f64>,
    cpu_celsius: Option<f64>,
    memory_used_bytes: Option<f64>,
    memory_used_percent: Option<u64>,
    #[serde(default)]
    disks: Vec<Disk>,
    running_coding_agents: Option<usize>,
    sampled_at: Option<Utc>,
    network_speed: Option<NetworkSpeed>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSpeed {
    pub received_bytes_per_second: f64,
    pub sent_bytes_per_second: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Disk {
    name: String,
    total_bytes: f64,
    free_bytes: f64,
    used_percent: Option<u64>,
    #[serde(default)]
    purgeable_bytes: f64,
    #[serde(default)]
    holds_home: bool,
}

#[derive(Deserialize)]
struct CodingAgent {
    _tag: String,
    tool: String,
    version: Option<String>,
}

#[derive(Deserialize)]
struct Features {
    repositories: bool,
    sessions: bool,
}

#[derive(Deserialize)]
struct Link {
    name: String,
    address: String,
}

impl Disk {
    fn free(&self) -> f64 {
        (self.free_bytes + self.purgeable_bytes).min(self.total_bytes)
    }

    fn used(&self) -> f64 {
        if self.total_bytes > 0.0 {
            1.0 - self.free() / self.total_bytes
        } else {
            0.0
        }
    }

    fn nearly_full(&self) -> bool {
        self.used() >= NEARLY_FULL_AT_ANY_SIZE
            || (self.used() >= NEARLY_FULL && self.free() < PLENTY_FREE)
    }

    fn cell(&self, detailed: bool) -> Cell {
        let used = self
            .used_percent
            .map_or_else(String::new, |used| format!("{used}% used · "));
        let nearly_full = self.nearly_full();
        let warning = if nearly_full { "nearly full · " } else { "" };
        let free = bytes(self.free());
        let space = if detailed {
            format!("{warning}{used}{free} free of {}", bytes(self.total_bytes))
        } else {
            format!("{warning}{used}{free} free")
        };
        cell(space).tone(if nearly_full { Tone::Bad } else { Tone::Plain })
    }
}

fn fullest(disks: &[Disk]) -> Option<&Disk> {
    disks
        .iter()
        .filter(|disk| disk.nearly_full())
        .max_by(|a, b| a.used().total_cmp(&b.used()))
        .or_else(|| disks.iter().find(|disk| disk.holds_home))
        .or(disks.first())
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    if input["machine"].is_string() {
        return show(page, answer, input);
    }
    let Machines {
        machines,
        fleet_stats,
    } = read(answer)?;
    let Some(first) = machines.first() else {
        page.title("No machines yet.");
        page.note("Add one in the dashboard, under Fleet › Add machine.");
        return Some(());
    };
    if let Some(stats) = fleet_stats {
        let n = stats.machines;
        page.note(format!(
            "{} · {} CPU cores · {} memory · {} disk",
            counted(n, "machine", "machines"),
            stats.cpu_cores.describe(n, |value| value.to_string()),
            stats.memory_bytes.describe(n, memory),
            stats.disk_bytes.describe(n, bytes)
        ));
    }
    let rows: Vec<Vec<Cell>> = machines
        .iter()
        .map(|machine| {
            let (status, online) = match machine.connection {
                Connection::Online { .. } => (cell("online"), true),
                Connection::Offline { seen } => (
                    cell(format!(
                        "offline, seen {}",
                        seen.map_or("never".into(), |at| page.screen.when(at))
                    ))
                    .tone(Tone::Bad),
                    false,
                ),
            };
            let usage = machine.usage.as_ref().filter(|_| online);
            let system = machine.system.as_ref();
            let total = system.and_then(|system| system.memory_bytes);
            let used = usage.and_then(|usage| usage.memory_used_percent);
            vec![
                cell(&machine.label).strong(),
                status,
                cell(
                    usage
                        .and_then(|usage| usage.cpu_used_share)
                        .map(percent)
                        .unwrap_or_default(),
                ),
                cell(match (used, total) {
                    (Some(used), Some(total)) => {
                        format!("{used}% of {}", memory(total))
                    }
                    (_, Some(total)) => memory(total),
                    _ => String::new(),
                }),
                machine
                    .usage
                    .as_ref()
                    .and_then(|usage| fullest(&usage.disks))
                    .map_or(cell(""), |disk| disk.cell(false)),
                cell(
                    system
                        .and_then(|system| system.os.as_deref())
                        .unwrap_or_default(),
                )
                .quiet(),
                cell(machine.hostname.as_deref().unwrap_or(&machine.label)).quiet(),
                cell(machine.ssh_name.as_deref().unwrap_or_default()),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("MACHINE").shrinks_to(10),
            column("STATUS").shrinks_to(12),
            column("CPU").right(),
            column("MEMORY").optional(),
            column("DISK").gives_way_to(24),
            column("SYSTEM").shrinks_to(12).optional(),
            column("HOSTNAME").shrinks_to(10).optional(),
            column("SSH NAME").shrinks_to(10).optional(),
        ],
        &rows,
    );
    page.hint(
        "See one in detail with",
        format!("fleetfrog machines show {}", shell_word(&first.label)),
    );
    Some(())
}

pub fn speed(network: &NetworkSpeed) -> String {
    format!(
        "{}/s down, {}/s up",
        bytes(network.received_bytes_per_second),
        bytes(network.sent_bytes_per_second)
    )
}

pub fn show(page: &mut Page, answer: &Value, _: &Value) -> Option<()> {
    let Machines { machines, .. } = read(answer)?;
    for machine in &machines {
        page.gap();
        page.title(&machine.label);
        let status = match machine.connection {
            Connection::Online { since } => {
                cell(format!("online, connected {}", when(page, since)))
            }
            Connection::Offline { seen } => cell(format!(
                "offline, seen {}",
                seen.map_or("never".into(), |at| page.screen.when(at))
            ))
            .tone(Tone::Bad),
        };
        let mut pairs = vec![("Status", status)];
        if let Some(hostname) = &machine.hostname {
            pairs.push(("Hostname", cell(hostname)));
        }
        if let Some(name) = &machine.ssh_name {
            pairs.push(("SSH name", cell(name)));
        }
        pairs.push((
            "Purpose",
            cell(machine.purpose.as_deref().unwrap_or_default()),
        ));
        if let Some(included) = machine.include_in_fleet_stats {
            pairs.push((
                "Fleet stats",
                cell(if included { "Included" } else { "Excluded" }),
            ));
        }
        if let Some(system) = &machine.system {
            pairs.push(("System", cell(system.os.as_deref().unwrap_or_default())));
            let model = system
                .model
                .as_ref()
                .and_then(|model| model.name.as_deref());
            pairs.push(("Model", cell(model.unwrap_or_default())));
            if let Some(cpu) = &system.cpu {
                let cores = cpu.cores.map(|n| counted(n, "core", "cores"));
                let parts = [cpu.model.clone(), cores].into_iter().flatten();
                pairs.push(("Processor", cell(parts.collect::<Vec<_>>().join(", "))));
            }
        }
        if let Some(usage) = &machine.usage {
            if let Some(count) = usage.running_coding_agents
                && matches!(machine.connection, Connection::Online { .. })
            {
                pairs.push(("Coding agent processes", cell(count.to_string())));
            }
            let busy = usage
                .cpu_used_share
                .map(|share| format!("{} busy", percent(share)));
            let heat = usage.cpu_celsius.map(|celsius| format!("{celsius:.0} °C"));
            let parts = [busy, heat].into_iter().flatten();
            pairs.push(("CPU", cell(parts.collect::<Vec<_>>().join(", "))));
            let total = machine
                .system
                .as_ref()
                .and_then(|system| system.memory_bytes);
            if let (Some(used), Some(total)) = (usage.memory_used_bytes, total) {
                let share = usage
                    .memory_used_percent
                    .map_or_else(String::new, |used| format!("{used}% · "));
                pairs.push((
                    "Memory",
                    cell(format!("{share}{} used of {}", memory(used), memory(total))),
                ));
            }
            if let Some(network) = &usage.network_speed {
                pairs.push(("Network", cell(speed(network))));
            }
            let measured = usage
                .sampled_at
                .filter(|_| matches!(machine.connection, Connection::Offline { .. }));
            pairs.push(("Measured", cell(when(page, measured))));
        }
        if let Some(booted) = machine.system.as_ref().and_then(|system| system.booted_at)
            && matches!(machine.connection, Connection::Online { .. })
        {
            let up = page.screen.now.millis() - booted.millis();
            pairs.push(("Up for", cell(duration(up as f64))));
        }
        pairs.push((
            "Agent",
            cell(machine.agent_version.as_deref().unwrap_or_default()),
        ));
        if let Some(features) = &machine.features {
            let off = match (features.repositories, features.sessions) {
                (true, true) => "",
                (false, true) => "repos",
                (true, false) => "sessions",
                (false, false) => "repos and sessions",
            };
            pairs.push(("Turned off", cell(off)));
        }
        page.pairs(2, &pairs);
        if let Some(usage) = machine
            .usage
            .as_ref()
            .filter(|usage| !usage.disks.is_empty())
        {
            page.heading("Disks");
            let rows: Vec<Vec<Cell>> = usage
                .disks
                .iter()
                .map(|disk| vec![cell(&disk.name), disk.cell(true)])
                .collect();
            page.table(2, &[column("").shrinks_to(10), column("")], &rows);
        }
        let installed: Vec<Vec<Cell>> = machine
            .coding_agents
            .iter()
            .flatten()
            .filter(|agent| agent._tag == "Installed")
            .map(|agent| {
                vec![
                    cell(agent_name(&agent.tool)),
                    cell(agent.version.as_deref().unwrap_or("installed")).quiet(),
                ]
            })
            .collect();
        if !installed.is_empty() {
            page.heading("Coding agents");
            page.table(2, &[column(""), column("")], &installed);
        }
        if !machine.links.is_empty() {
            page.heading("Links");
            for link in &machine.links {
                page.line(2, &[cell(&link.name), cell(&link.address).quiet()]);
            }
        }
    }
    Some(())
}
