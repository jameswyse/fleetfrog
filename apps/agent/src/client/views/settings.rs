use super::super::page::{Cell, Page, cell, clean, column, one_line, shell_word};
use super::super::settings::spelling;
use super::super::terminal::{Screen, Tone};
use super::super::values::{bytes, counted, duration};
use super::{
    actions, agent_updates, cleanup, disk_use, folders, inspections, machine_removal, read,
    repo_name, tidy, typed,
};
use serde::Deserialize;
use serde_json::{Map, Value};

fn about(area: &str) -> &'static str {
    match area {
        "about" => "This hub's version, machines and database",
        "updates" => "Check for a new version of the hub",
        "users" => "Users and roles",
        "sign-in" => "Sign-in methods, OpenID Connect and Gravatar",
        "pairing" => "Pair a new machine",
        "account" => "Sign-in methods and linked accounts",
        "clients" => "Clients and their permissions",
        "alerts" => "Dismiss alerts, or turn them off and on",
        "preferences" => "Display and Library scripts",
        "project-groups" => "Project groups, membership and icons",
        "problem" => "Edit, separate, dismiss or reopen a problem",
        "move-session" => "Ask to move a session to another project",
        "confirm-result" => "Ask to confirm a project result",
        "scanning" => "How often machines and GitHub are checked",
        "prices" => "What models and GitHub Actions runners cost",
        "cleanup" => "Branches to leave out of the clean-up",
        "automation" => "Updating agents and emptying the trash",
        "library" => "The largest file you can save",
        "repos" => "Repo groups, pins and order",
        "github" => "Connections and ignored owners",
        "tailscale" => "Connection and ignored devices",
        "sandboxes" => "Cloud sandbox readings and connections",
        "backups" => "Destination, schedule, retention and recent runs",
        "machines" => "A machine's name, purpose, Archive folder and repos",
        "machine-groups" => "How machines are grouped",
        _ => "",
    }
}

fn unit(key: &str, value: &Value) -> String {
    let Some(number) = value.as_f64() else {
        return String::new();
    };
    if key.ends_with("Seconds") {
        duration(number * 1000.0)
    } else if key.ends_with("Bytes") {
        bytes(number)
    } else {
        String::new()
    }
}

fn written(value: &Value) -> String {
    match value {
        Value::Null => "not set".into(),
        Value::Bool(true) => "true".into(),
        Value::Bool(false) => "false".into(),
        Value::String(text) => one_line(text),
        Value::Array(items) if items.is_empty() => "none".into(),
        Value::Array(items) => items
            .iter()
            .map(|item| {
                item["name"]
                    .as_str()
                    .map_or_else(|| written(item), one_line)
            })
            .collect::<Vec<_>>()
            .join(", "),
        Value::Object(item) => item
            .get("_tag")
            .or(item.get("name"))
            .and_then(Value::as_str)
            .map_or_else(|| value.to_string(), one_line),
        Value::Number(_) => value.to_string(),
    }
}

fn values(page: &mut Page, current: &Map<String, Value>, hidden: &[&str]) {
    let rows: Vec<Vec<Cell>> = current
        .iter()
        .filter(|(key, _)| !hidden.contains(&key.as_str()))
        .map(|(key, value)| {
            vec![
                cell(spelling(key)).strong(),
                if value.is_null() {
                    cell(written(value)).quiet()
                } else {
                    cell(written(value))
                },
                cell(unit(key, value)).quiet(),
            ]
        })
        .collect();
    page.table(
        0,
        &[
            column("SETTING"),
            column("VALUE").shrinks_to(16),
            column(""),
        ],
        &rows,
    );
}

pub fn list(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    let area = typed(input, "area");
    if area.is_empty() {
        let areas: Vec<String> = read(&answer["areas"])?;
        let rows: Vec<Vec<Cell>> = areas
            .iter()
            .map(|area| vec![cell(area).strong(), cell(about(area))])
            .collect();
        page.table(0, &[column(""), column("").shrinks_to(20)], &rows);
        page.hint(
            "See the values in one, such as with",
            "fleetfrog settings scanning",
        );
        return Some(());
    }
    let current = &answer["current"];
    if current.is_null() {
        page.title(answer["help"].as_str()?);
        match area {
            "github" => page.hint(
                "Ask to connect with",
                "fleetfrog settings set github owner=null",
            ),
            "tailscale" => page.hint(
                "Ask to connect with",
                "fleetfrog settings set tailscale connect=true",
            ),
            _ => {}
        }
        return Some(());
    }
    let target = input["target"].as_str().map(shell_word);
    match (area, &target) {
        ("users", _) => {
            for user in current["users"].as_array()? {
                page.title(one_line(typed(user, "displayName")));
                values(page, user.as_object()?, &["displayName"]);
                page.gap();
            }
            values(page, current.as_object()?, &["users"]);
            page.prose(0, Tone::Plain, answer["help"].as_str()?, None);
        }
        ("about", _) => {
            let hidden: &[&str] = if current["newerVersion"].is_null() {
                &["newerVersion"]
            } else {
                &[]
            };
            values(page, current.as_object()?, hidden);
        }
        ("updates", _) => {
            let version = one_line(current["hubVersion"].as_str()?);
            let answer = current["newerVersion"].as_str().map_or_else(
                || format!("FleetFrog {version} is up to date."),
                |newer| {
                    format!(
                        "FleetFrog {} is available. This hub runs {version}.",
                        one_line(newer)
                    )
                },
            );
            page.prose(0, Tone::Plain, &answer, None);
        }
        ("pairing" | "sign-in", _) => {
            values(page, current.as_object()?, &[]);
            page.prose(0, Tone::Plain, answer["help"].as_str()?, None);
        }
        ("alerts", _) => {
            let alerts = current["alerts"].as_array()?;
            if alerts.is_empty() {
                page.note("Nothing needs attention.");
            } else {
                let rows: Vec<Vec<Cell>> = alerts
                    .iter()
                    .map(|alert| {
                        let dismissed = alert["dismissed"] == true;
                        vec![
                            cell(written(&alert["title"])).strong(),
                            cell(written(&alert["id"])),
                            cell(if dismissed { "Dismissed" } else { "" }).quiet(),
                        ]
                    })
                    .collect();
                page.table(
                    0,
                    &[column("ALERT").shrinks_to(16), column("ID"), column("")],
                    &rows,
                );
            }
            let off = current["turnedOff"].as_array()?;
            if !off.is_empty() {
                page.heading("Turned off");
                let rows: Vec<Vec<Cell>> = off
                    .iter()
                    .map(|each| {
                        let everywhere = each["subject"].is_null();
                        vec![
                            cell(if everywhere {
                                "Everywhere".into()
                            } else {
                                one_line(each["title"].as_str().unwrap_or_default())
                            })
                            .strong(),
                            cell(written(&each["condition"])),
                            cell(each["subject"].as_str().unwrap_or_default()),
                        ]
                    })
                    .collect();
                page.table(
                    0,
                    &[
                        column("ALERT").shrinks_to(16),
                        column("CONDITION").shrinks_to(12),
                        column("SUBJECT").keeps_end(),
                    ],
                    &rows,
                );
            }
            if let Some(first) = alerts.first() {
                let dismissed = first["dismissed"] == true;
                page.hint(
                    if dismissed {
                        "Restore an alert with"
                    } else {
                        "Dismiss an alert with"
                    },
                    format!(
                        "fleetfrog settings set alerts id={} dismissed={}",
                        shell_word(first["id"].as_str()?),
                        !dismissed
                    ),
                );
                page.hint(
                    "Turn it off everywhere with",
                    format!(
                        "fleetfrog settings set alerts condition={} on=false",
                        shell_word(first["condition"].as_str()?)
                    ),
                );
            }
            if let Some(first) = off.first() {
                let subject = first["subject"]
                    .as_str()
                    .map(|subject| format!(" subject={}", shell_word(subject)))
                    .unwrap_or_default();
                page.hint(
                    "Turn one on again with",
                    format!(
                        "fleetfrog settings set alerts condition={}{subject} on=true",
                        shell_word(first["condition"].as_str()?)
                    ),
                );
            }
        }
        ("clients", _) => {
            for client in current["clients"].as_array()? {
                page.title(one_line(
                    client["label"].as_str().unwrap_or("Unnamed client"),
                ));
                values(page, client.as_object()?, &["label", "revision"]);
                page.gap();
            }
            values(page, current.as_object()?, &["clients"]);
            page.prose(0, Tone::Plain, answer["help"].as_str()?, None);
        }
        ("project-groups", _) => {
            let projects = current["appearances"].as_array()?;
            for group in current["groups"].as_array()? {
                page.title(one_line(group["name"].as_str()?));
                values(page, group.as_object()?, &["name"]);
                for project in projects.iter().filter(|p| p["groupId"] == group["id"]) {
                    values(page, project.as_object()?, &["groupId"]);
                }
                page.gap();
            }
            let mut ungrouped = projects
                .iter()
                .filter(|p| p["groupId"].is_null())
                .peekable();
            if ungrouped.peek().is_some() {
                page.title("Ungrouped");
                for project in ungrouped {
                    values(page, project.as_object()?, &["groupId"]);
                }
                page.gap();
            }
            values(page, current.as_object()?, &["groups", "appearances"]);
            let help = answer["help"].as_str()?.replace("groupId", "group-id");
            page.prose(0, Tone::Plain, &help, None);
        }
        ("problem" | "move-session", _) => {
            values(page, current.as_object()?, &[]);
            page.prose(0, Tone::Plain, answer["help"].as_str()?, None);
        }
        ("account" | "preferences" | "confirm-result", _) => {
            values(page, current.as_object()?, &[]);
            page.prose(0, Tone::Plain, answer["help"].as_str()?, None);
            match area {
                "account" if current["password"] != true => {}
                "account" => page.hint(
                    "Ask to change your password with",
                    "fleetfrog settings set account change=true",
                ),
                "preferences" => page.hint(
                    "Change the theme with",
                    "fleetfrog settings set preferences color-scheme=dark",
                ),
                _ => page.hint(
                    "Ask to confirm this result with",
                    format!("fleetfrog settings set confirm-result --target {}", target?),
                ),
            }
        }
        ("machines", None) => {
            #[derive(Deserialize)]
            struct Machine {
                name: String,
            }
            let machines: Vec<Machine> = read(current)?;
            let first = machines.first()?;
            page.title("Choose a machine.");
            for machine in &machines {
                page.line(2, &[cell(&machine.name)]);
            }
            page.hint(
                "See its settings with",
                format!(
                    "fleetfrog settings machines --target {}",
                    shell_word(&first.name)
                ),
            );
        }
        ("machines", Some(target)) => {
            let machine = current.as_object()?;
            page.title(machine.get("name")?.as_str()?);
            page.gap();
            values(page, machine, &["machineId", "name"]);
            page.hint(
                "Change one with",
                format!("fleetfrog settings set machines --target {target} purpose=server"),
            );
        }
        ("prices", None) => prices(page, answer)?,
        ("prices", Some(_)) => price(page, current)?,
        ("machine-groups", _) => groups(page, current)?,
        ("repos", _) => layout(page, current)?,
        ("github", _) => {
            if let Some(connections) = current["connections"].as_array() {
                for connection in connections {
                    page.title(format!(
                        "GitHub for {}",
                        one_line(connection["owner"].as_str()?)
                    ));
                    values(page, connection.as_object()?, &["owner"]);
                }
            }
            ignored(page, current, "github", "owners", "owner", "owner")?;
            page.hint(
                "Ask to connect or replace a token with",
                "fleetfrog settings set github owner=<owner>",
            );
        }
        ("tailscale", _) => {
            page.title("Tailscale connection");
            values(page, current.as_object()?, &["ignored", "devices"]);
            ignored(page, current, "tailscale", "devices", "device", "node-id")?;
            page.hint(
                "Ask to replace the credential with",
                "fleetfrog settings set tailscale connect=true",
            );
        }
        ("sandboxes", _) => {
            for provider in current["providers"].as_array()? {
                super::sandboxes::show(page, provider)?;
            }
            page.title("Cloud sandboxes");
            values(page, current.as_object()?, &["providers", "groups"]);
            for group in current["groups"].as_array()? {
                page.line(
                    2,
                    &[cell(group["id"].as_str()?), cell(group["name"].as_str()?)],
                );
            }
            page.hint(
                "Ask to connect a provider with",
                "fleetfrog settings set sandboxes provider=boat",
            );
        }
        ("backups", _) => {
            if let Some(settings) = current["settings"].as_object() {
                page.title("Bucket and schedule");
                values(page, settings, &[]);
            } else if !current["mounted"].is_object() {
                page.title("Automatic backups are off");
            }
            if let Some(drive) = current["drive"].as_object() {
                page.title("Drive at /backups");
                values(page, drive, &[]);
            }
            if let Some(folder) = current["mounted"].as_object() {
                page.title("Mounted folder at /backups");
                values(page, folder, &[]);
                page.hint(
                    "Ask for a folder backup with",
                    "fleetfrog settings set backups run-folder=true",
                );
            }
            values(
                page,
                current.as_object()?,
                &["settings", "mounted", "drive"],
            );
            page.prose(0, Tone::Plain, answer["help"].as_str()?, None);
            if current["settings"].is_object() {
                page.hint(
                    "Ask for a backup with",
                    "fleetfrog settings set backups run-now=true",
                );
            }
        }
        ("cleanup", _) => {
            let branches: Vec<String> = read(&current["ignoredBranches"])?;
            page.title("Branches the clean-up leaves alone");
            for branch in &branches {
                page.line(2, &[cell(branch)]);
            }
            if branches.is_empty() {
                page.line(2, &[cell("none").quiet()]);
            }
            page.hint(
                "Add one with",
                "fleetfrog settings set cleanup branch=release ignored=true",
            );
            page.note("Take one off with ignored=false.");
        }
        _ => {
            let current = current.as_object()?;
            values(page, current, &[]);
            let (key, value) = current
                .iter()
                .find(|(_, value)| !value.is_null())
                .or(current.iter().next())?;
            let value = value
                .as_str()
                .map_or_else(|| value.to_string(), str::to_owned);
            page.hint(
                "Change one with",
                format!(
                    "fleetfrog settings set {} {}={}",
                    shell_word(area),
                    spelling(key),
                    shell_word(&value)
                ),
            );
        }
    }
    Some(())
}

fn rate(value: f64) -> String {
    let text = format!("{value:.4}");
    let trimmed = text.trim_end_matches('0');
    let decimals = trimmed.len() - trimmed.find('.').unwrap_or(0) - 1;
    format!("${value:.*}", decimals.max(2))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelPrice {
    input: f64,
    output: f64,
    cache_read: Option<f64>,
    cache_write: Option<f64>,
}

impl ModelPrice {
    fn cells(&self) -> Vec<Cell> {
        [
            Some(self.input),
            Some(self.output),
            self.cache_read,
            self.cache_write,
        ]
        .into_iter()
        .map(|price| cell(price.map(rate).unwrap_or_default()))
        .collect()
    }
}

fn model_table(page: &mut Page, rows: Vec<Vec<Cell>>) {
    page.table(
        0,
        &[
            column("MODEL").shrinks_to(16),
            column("INPUT").right(),
            column("OUTPUT").right(),
            column("CACHE READ").right().optional(),
            column("CACHE WRITE").right().optional(),
            column("").optional(),
        ],
        &rows,
    );
}

fn prices(page: &mut Page, answer: &Value) -> Option<()> {
    #[derive(Deserialize)]
    struct Prices {
        models: Vec<Model>,
        runners: Runners,
    }
    #[derive(Deserialize)]
    struct Model {
        model: String,
        #[serde(flatten)]
        price: ModelPrice,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Runners {
        built_in: Vec<Runner>,
        custom: Vec<Runner>,
    }
    #[derive(Deserialize)]
    struct Runner {
        runner: Value,
        default: Option<f64>,
        #[serde(rename = "override")]
        changed: Option<f64>,
        price: Option<f64>,
    }
    let Prices { models, runners } = read(&answer["current"])?;
    if models.is_empty() {
        page.title("Every model uses its listed price.");
    } else {
        page.title("Models with their own price, per million tokens");
        page.gap();
        let rows = models
            .iter()
            .map(|model| {
                let mut row = vec![cell(&model.model)];
                row.extend(model.price.cells());
                row.push(cell(""));
                row
            })
            .collect();
        model_table(page, rows);
    }
    let unpriced: Vec<Value> = read(&answer["unpriced"]).unwrap_or_default();
    if !unpriced.is_empty() {
        page.heading("Models you used that have no price");
        for model in &unpriced {
            let name = model
                .as_str()
                .or(model["model"].as_str())
                .unwrap_or_default();
            page.line(2, &[cell(name).tone(Tone::Warning)]);
        }
    }
    page.heading("GitHub Actions runners, per minute");
    let rows: Vec<Vec<Cell>> = runners
        .built_in
        .iter()
        .chain(&runners.custom)
        .map(|runner| {
            let name = &runner.runner;
            let price = runner.changed.or(runner.price).or(runner.default);
            vec![
                cell(
                    name["name"]
                        .as_str()
                        .or(name["label"].as_str())
                        .unwrap_or_default(),
                ),
                cell(price.map(rate).unwrap_or_default()).strong(),
                cell(match (runner.changed, runner.default) {
                    (Some(_), Some(listed)) => format!("instead of {}", rate(listed)),
                    _ => String::new(),
                })
                .quiet(),
            ]
        })
        .collect();
    page.table(
        2,
        &[column("").shrinks_to(12), column("").right(), column("")],
        &rows,
    );
    page.hint(
        "See one model's price with",
        "fleetfrog settings prices --target <model>",
    );
    Some(())
}

fn price(page: &mut Page, current: &Value) -> Option<()> {
    let model = current["model"].as_str()?;
    let listed: Option<ModelPrice> = read(&current["listed"])?;
    let changed = current["override"]
        .is_object()
        .then(|| read::<ModelPrice>(&current["override"]));
    let mut rows = Vec::new();
    for (price, note) in [(changed.flatten(), "your price"), (listed, "listed price")] {
        if let Some(price) = price {
            let mut row = vec![cell(model)];
            row.extend(price.cells());
            row.push(cell(note).quiet());
            rows.push(row);
        }
    }
    if rows.is_empty() {
        page.title(format!("{model} has no price, so its cost isn't counted."));
        page.hint(
            "Set one, in US dollars per million tokens, with",
            format!(
            "fleetfrog settings set prices --target {} price='{{\"input\":1,\"output\":5,\"cacheRead\":null,\"cacheWrite\":null}}'",
            shell_word(model)
        ));
        return Some(());
    }
    page.facts(0, &["US dollars per million tokens"], None);
    page.gap();
    model_table(page, rows);
    Some(())
}

fn groups(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    struct Groups {
        groups: Vec<Group>,
        machines: Vec<Machine>,
    }
    #[derive(Deserialize)]
    struct Group {
        id: String,
        name: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Machine {
        name: String,
        group_id: Option<String>,
    }
    let Groups { groups, machines } = read(current)?;
    let members = |id: Option<&str>| {
        machines
            .iter()
            .filter(|machine| match id {
                Some(_) => machine.group_id.as_deref() == id,
                None => !groups
                    .iter()
                    .any(|group| Some(&group.id) == machine.group_id.as_ref()),
            })
            .map(|machine| machine.name.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut rows: Vec<Vec<Cell>> = groups
        .iter()
        .map(|group| vec![cell(&group.name).strong(), cell(members(Some(&group.id)))])
        .collect();
    let rest = members(None);
    if !rest.is_empty() {
        rows.push(vec![cell("No group").quiet(), cell(rest)]);
    }
    page.table(
        0,
        &[
            column("GROUP").shrinks_to(12),
            column("MACHINES").shrinks_to(20),
        ],
        &rows,
    );
    page.note("Arrange groups in the dashboard, under Fleet.");
    Some(())
}

fn layout(page: &mut Page, current: &Value) -> Option<()> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Layout {
        sort: String,
        group_by_owner: bool,
        pinned: Vec<String>,
        groups: Vec<Group>,
    }
    #[derive(Deserialize)]
    struct Group {
        name: String,
        repositories: Vec<String>,
    }
    let layout: Layout = read(current)?;
    let names = |keys: &[String]| {
        keys.iter()
            .map(|key| repo_name(key))
            .collect::<Vec<_>>()
            .join(", ")
    };
    page.pairs(
        0,
        &[
            ("Sorted by", cell(&layout.sort)),
            (
                "Grouped by owner",
                cell(if layout.group_by_owner { "yes" } else { "no" }),
            ),
            (
                "Pinned",
                cell(if layout.pinned.is_empty() {
                    "none".into()
                } else {
                    names(&layout.pinned)
                }),
            ),
        ],
    );
    if !layout.groups.is_empty() {
        page.heading("Groups");
        let rows: Vec<Vec<Cell>> = layout
            .groups
            .iter()
            .map(|group| vec![cell(&group.name).strong(), cell(names(&group.repositories))])
            .collect();
        page.table(
            2,
            &[column("").shrinks_to(12), column("").shrinks_to(20)],
            &rows,
        );
    }
    page.note("Arrange repos in the dashboard, under Repos.");
    Some(())
}

fn ignored(
    page: &mut Page,
    current: &Value,
    area: &str,
    all: &str,
    noun: &str,
    field: &str,
) -> Option<()> {
    let left_out: Vec<String> = read(&current["ignored"])?;
    let entries = current[all].as_array()?;
    let id = |entry: &Value| {
        entry
            .as_str()
            .or(entry["nodeId"].as_str())
            .unwrap_or_default()
            .to_owned()
    };
    let mut rows: Vec<Vec<Cell>> = entries
        .iter()
        .map(|entry| {
            let key = id(entry);
            let out = left_out.contains(&key);
            vec![
                cell(entry["name"].as_str().unwrap_or(&key)),
                cell(if out { "ignored" } else { "not connected" }).quiet(),
                cell(if entry.is_string() { "" } else { &key }).quiet(),
            ]
        })
        .collect();
    rows.extend(
        left_out
            .iter()
            .filter(|key| !entries.iter().any(|entry| id(entry) == **key))
            .map(|key| vec![cell(key), cell("ignored").quiet(), cell("")]),
    );
    if rows.is_empty() {
        page.title(format!("No ignored or unconnected {noun}s."));
        return Some(());
    }
    page.table(0, &[column(""), column(""), column("")], &rows);
    page.hint(
        "Leave one out with",
        format!("fleetfrog settings set {area} {field}=<{noun}> ignored=true"),
    );
    Some(())
}

pub fn changed(page: &mut Page, answer: &Value, input: &Value) -> Option<()> {
    if answer["applied"].as_str()? == "ApprovalRequested" {
        return actions::asked(page, answer);
    }
    let changes = input["changes"].as_array()?;
    let changes: Vec<_> = changes
        .iter()
        .filter_map(Value::as_str)
        .filter_map(|change| change.split_once('='))
        .collect();
    match changes[..] {
        [(name, value)] => page.title(format!("Saved. {name} is now {value}.")),
        _ => page.title("Saved."),
    }
    Some(())
}

pub fn review(
    screen: &Screen,
    area: &str,
    answer: &Value,
    change: &Value,
    input: &Value,
) -> String {
    let mut page = Page::new(screen);
    let current = &answer["current"];
    if matches!(
        area,
        "fetch" | "pull" | "fast-forward" | "switch" | "stash" | "discard"
    ) {
        let chosen = chosen_copies(current, change);
        if let Some(ready) = actions::copies_table(&mut page, &chosen, area, input) {
            page.gap();
            let question = counted(ready, "copy", "copies");
            page.title(match area {
                "fetch" => format!("Fetch {question}?"),
                "pull" => format!("Pull {question}?"),
                "fast-forward" => format!(
                    "Fast-forward {}?",
                    change["branch"].as_str().unwrap_or_default()
                ),
                "stash" => "Stash the changes in this copy?".into(),
                "discard" => {
                    "Ask to discard these changes? Nothing changes until you approve it.".into()
                }
                "switch" if change["stashChanges"] == true => format!(
                    "Stash tracked changes and switch this copy to {}?",
                    change["branch"].as_str().unwrap_or_default()
                ),
                _ => format!(
                    "Switch this copy to {}?",
                    change["branch"].as_str().unwrap_or_default()
                ),
            });
            return page.finish();
        }
    }
    if area == "clone"
        && let Some(clones) = change["clones"].as_array()
    {
        for clone in clones {
            let text = |key: &str| clone[key].as_str().unwrap_or_default();
            page.prose(
                0,
                Tone::Plain,
                &format!(
                    "{} to {} on {}",
                    repo_name(text("repositoryKey")),
                    text("destination"),
                    actions::machine(input, text("machineId"))
                ),
                None,
            );
        }
        page.gap();
        page.title("Clone this?");
        return page.finish();
    }
    let question = match area {
        "inspect" => inspections::question(current, change),
        "disk-use" => disk_use::question(current, change),
        "update-agent" => agent_updates::review(&mut page, current, change),
        "folders" => folders::question(current, change),
        "archive" | "unarchive" => {
            cleanup::place_question(&mut page, &chosen_copies(current, change), area)
        }
        "clear-build-files" => cleanup::build_question(&mut page, current, change),
        "share-archive" | "restore-archive" => cleanup::shared(&mut page, current, Some(change)),
        "trash" => cleanup::trash_question(&mut page, current, change),
        "delete-copy" => cleanup::delete_copy_question(&mut page, current),
        "restore" => cleanup::restore_question(&mut page, current, change),
        "empty-trash" => cleanup::deletion_question(&mut page, current, change),
        "delete-branches" | "drop-stashes" => tidy::question(&mut page, current, area, change),
        "remove-worktree" => tidy::worktree_question(&mut page, current, change),
        "forget" => cleanup::forget_question(current, change),
        "remove-machine" => machine_removal::question(current),
        "delete-project" => actions::delete_project_question(current),
        "delete-record" => actions::delete_record_question(current),
        "delete-session" => actions::delete_session_question(current),
        "library-version" => actions::library_version_question(current, change),
        _ => None,
    };
    if let Some(question) = question {
        page.title(question);
        return page.finish();
    }
    if area == "rescan" {
        page.title(format!(
            "Ask {} to look for repos and changes?",
            current["name"].as_str().unwrap_or("it")
        ));
        return page.finish();
    }
    if area == "library-item"
        && let Some(item) = actions::library_question(current)
    {
        page.title(format!(
            "Ask to permanently delete {item}? This request needs your approval."
        ));
        return page.finish();
    }
    if area == "batch" {
        page.title("Stop what hasn't run yet?");
        return page.finish();
    }
    if area == "confirm-result" {
        page.title(one_line(typed(current, "project")));
        page.prose(0, Tone::Plain, &one_line(typed(current, "title")), None);
        page.title("Request confirmation? Nothing changes until you approve it.");
        return page.finish();
    }
    if input["action"] == "RevokeClient" {
        let name = current["clients"]
            .as_array()
            .and_then(|clients| {
                clients
                    .iter()
                    .find(|client| client["id"] == change["clientId"])
            })
            .and_then(|client| client["label"].as_str())
            .unwrap_or("Unnamed client");
        page.title(format!("Revoke access for {}?", one_line(name)));
    }
    let changes: Vec<(String, String)> = change
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, _)| !matches!(key.as_str(), "machineId" | "batchId" | "reason"))
        .map(|(key, next)| {
            let before = current.get(key).map_or(String::new(), |before| {
                format!("{} → ", with_unit(key, before))
            });
            (spelling(key), format!("{before}{}", with_unit(key, next)))
        })
        .collect();
    for (name, change) in changes {
        page.title(name);
        page.prose(2, Tone::Plain, &change, None);
    }
    page.gap();
    if change["repos"] == false {
        page.prose(
            0,
            Tone::Plain,
            "FleetFrog hides this machine's repos and stops acting on them. No files are deleted.",
            None,
        );
    }
    if change
        .get("archiveFolder")
        .is_some_and(|folder| *folder != current["archiveFolder"])
        && current["archiveFolder"].is_string()
    {
        page.prose(0, Tone::Plain, "Nothing moves. FleetFrog stops listing copies in the old folder unless a repo folder holds them.", None);
    }
    let empties_sooner = change["emptyTrashDays"].as_u64().is_some_and(|days| {
        current["emptyTrashDays"]
            .as_u64()
            .is_none_or(|before| days < before)
    });
    let needs_approval = match area {
        "github" | "tailscale" => change.get("ignored").is_none(),
        "sandboxes" => change.get("before").is_none(),
        "backups" | "clients" | "account" | "users" | "pairing" | "move-session" => true,
        "problem" => change.get("dismiss").is_some() || change.get("reopen").is_some(),
        "project-groups" => change.get("deleteGroup").is_some(),
        "sign-in" => {
            change.get("disableGravatar").is_none() && change.get("providerIcon").is_none()
        }
        "machines" => ["sessions", "tool", "reconnect"]
            .iter()
            .any(|key| change.get(key).is_some()),
        "preferences" => change.get("enable").is_some() || change.get("show").is_some(),
        _ => false,
    };
    if needs_approval {
        page.title("Request approval? Nothing changes until you approve it.");
        return page.finish();
    }
    if empties_sooner {
        page.title("Ask to save this? Nothing changes until you approve it.");
        return page.finish();
    }
    page.title(
        match current["name"].as_str().filter(|_| area == "machines") {
            Some(name) => format!("Save this for {}?", one_line(name)),
            None => "Save this?".into(),
        },
    );
    page.finish()
}

fn with_unit(key: &str, value: &Value) -> String {
    let unit = unit(key, value);
    let structured = value.is_object()
        || value
            .as_array()
            .is_some_and(|items| items.iter().any(Value::is_object));
    let text = if structured {
        clean(&value.to_string())
    } else {
        written(value)
    };
    if unit.is_empty() {
        text
    } else {
        format!("{text} ({unit})")
    }
}

fn chosen_copies(current: &Value, change: &Value) -> Value {
    let same = |copy: &Value, target: &Value| {
        copy["path"] == target["path"] && copy["machineId"] == target["machineId"]
    };
    let Some(copies) = current.as_array() else {
        return current.clone();
    };
    copies
        .iter()
        .filter(
            |copy| match change["targets"].as_array().or(change["copies"].as_array()) {
                Some(targets) => targets.iter().any(|target| same(copy, target)),
                None => !change["path"].is_string() || same(copy, change),
            },
        )
        .cloned()
        .collect()
}
