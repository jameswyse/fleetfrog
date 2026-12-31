use super::connection::Account;
use super::page::one_line;
use crate::{config, git};
use serde_json::{Value, json};

fn rows<'a>(value: &'a Value, key: &str) -> Result<&'a [Value], String> {
    value[key]
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| format!("The hub didn't return {key}."))
}

pub fn not_found(kind: &str) -> String {
    let find = match kind {
        "project" => "Run fleetfrog projects to see yours.",
        "problem" => "Run fleetfrog problems to see the open ones.",
        "machine" => "Run fleetfrog machines to see yours.",
        "repo" => "Run fleetfrog repos to see yours.",
        "repo or machine" => "Run fleetfrog repos or fleetfrog machines to see yours.",
        "session" => "Run fleetfrog sessions list --text <words> to find it.",
        "item" => "Run fleetfrog library search <words> to find it.",
        _ => "Run fleetfrog projects show <project> to see what it has.",
    };
    let kind = match kind {
        "item" => "Library item",
        "problem" => "open problem",
        _ => kind,
    };
    json!({"reason":"NotFound","message":format!("No {kind} matches that name or ID. {find}")})
        .to_string()
}

fn named<'a>(items: &'a [Value], name: &str, labels: &[&str]) -> Vec<&'a Value> {
    let matching = |same: fn(&str, &str) -> bool| -> Vec<&'a Value> {
        items
            .iter()
            .filter(|item| {
                labels
                    .iter()
                    .filter_map(|label| item[*label].as_str())
                    .any(|label| same(label, name))
            })
            .collect()
    };
    let exact = matching(|label, name| label == name);
    if exact.is_empty() {
        matching(|label, name| label.to_lowercase() == name.to_lowercase())
    } else {
        exact
    }
}

fn choose(items: &[&Value], kind: &str, name: &str, id: &str) -> Result<String, String> {
    let candidates: Vec<_> = items
        .iter()
        .filter_map(|v| {
            v[id]
                .as_str()
                .map(|key| (v[name].as_str().unwrap_or_default(), key))
        })
        .collect();
    choose_pair(&candidates, kind)
}

fn choose_pair(candidates: &[(&str, &str)], kind: &str) -> Result<String, String> {
    match candidates {
        [] => Err(not_found(kind)),
        [(_, key)] => Ok(key.to_string()),
        _ => {
            let list = candidates
                .iter()
                .map(|(label, key)| format!("  {}  {}", one_line(label), one_line(key)))
                .collect::<Vec<_>>()
                .join("\n");
            Err(format!(
                "More than one {kind} matches. Use an ID instead of the name.\n{list}"
            ))
        }
    }
}

fn folder() -> Result<String, String> {
    std::env::current_dir()
        .ok()
        .and_then(|p| p.into_os_string().into_string().ok())
        .ok_or_else(|| "Could not read the current folder.".into())
}

async fn enclosing_checkout(directory: &str) -> Option<git::CheckoutLocation> {
    let root = crate::process::run_git("/", &["-C", directory, "rev-parse", "--show-toplevel"])
        .await
        .ok()?;
    git::locate_checkout(root.strip_suffix('\n')?).await
}

impl Account {
    pub async fn action_target(&self, area: &str, name: &str) -> Result<String, String> {
        let accepts_machine = matches!(
            area,
            "fetch"
                | "pull"
                | "archive"
                | "unarchive"
                | "restore"
                | "empty-trash"
                | "delete-branches"
                | "drop-stashes"
        );
        if (name == "all" && (accepts_machine || area == "clone"))
            || (area == "clone" && name.starts_with("github:"))
            || (accepts_machine && config::is_uuid(name))
            || name.starts_with("remote:")
            || name.starts_with("root:")
        {
            return Ok(name.to_owned());
        }
        let repos = self.call("actions-list", json!({"area":area})).await?;
        let mut candidates = Vec::new();
        for repo in named(rows(&repos, "current")?, name, &["label", "name"]) {
            if let Some(key) = repo["key"].as_str() {
                candidates.push((repo["label"].as_str().unwrap_or(name), key));
            }
        }
        if !accepts_machine {
            return choose_pair(&candidates, "repo");
        }
        let machines = self.call("actions-list", json!({"area":"rescan"})).await?;
        for machine in named(rows(&machines, "current")?, name, &["name"]) {
            if let Some(id) = machine["machineId"].as_str() {
                candidates.push((name, id));
            }
        }
        choose_pair(&candidates, "repo or machine")
    }

    pub async fn ssh_machine(&self, name: &str) -> Result<Value, String> {
        let answer = self.call("machines-list", json!({})).await?;
        let wanted = name.to_lowercase();
        let matches: Vec<&Value> = rows(&answer, "machines")?
            .iter()
            .filter(|machine| {
                ["label", "hostname", "sshName", "machineId"]
                    .iter()
                    .filter_map(|key| machine[*key].as_str())
                    .any(|alias| alias.to_lowercase() == wanted)
            })
            .collect();
        let id = choose(&matches, "machine", "label", "machineId")?;
        let answer = self.call("machines-list", json!({"machine":id})).await?;
        rows(&answer, "machines")?
            .iter()
            .find(|machine| machine["machineId"].as_str() == Some(&id))
            .cloned()
            .ok_or_else(|| not_found("machine"))
    }

    pub async fn machine_names(&self) -> Value {
        let mut names = json!({});
        if let Ok(page) = self.call("actions-list", json!({"area":"rescan"})).await {
            for machine in page["current"].as_array().into_iter().flatten() {
                if let Some(id) = machine["machineId"].as_str() {
                    names[id] = machine["name"].clone();
                }
            }
        }
        names
    }

    pub async fn closed_problem(&self, input: &Value) -> Option<&'static str> {
        let query = json!({"project":input["project"],"limit":2147483647});
        let list = self.call("problems-list", query).await.ok()?;
        let problems = list["problems"].as_array()?;
        let problem = problems
            .iter()
            .find(|row| row["problemId"] == input["problem"])?;
        match problem["status"].as_str()? {
            "fixed" => Some("That problem is already marked as fixed."),
            "dismissed" => Some("That problem was dismissed, so it can't be marked as fixed."),
            _ => None,
        }
    }

    async fn search_title(&self, kind: &str, name: &str, archived: bool) -> Result<String, String> {
        let (tool, key, text, label, next, cursor) = match kind {
            "id" => ("library-search", "items", "query", "name", "next", "after"),
            "item" => (
                "library-search",
                "items",
                "text",
                "title",
                "before",
                "before",
            ),
            _ => (
                "sessions-list",
                "sessions",
                "text",
                "title",
                "before",
                "before",
            ),
        };
        let mut query = json!({});
        if kind == "id" || name.chars().count() >= 3 {
            query[text] = json!(name);
        }
        if archived {
            query["archived"] = json!(true);
        }
        let mut matches = Vec::new();
        let mut seen = std::collections::HashSet::new();
        loop {
            let page = self.call(tool, query.clone()).await?;
            matches.extend(
                rows(&page, key)?
                    .iter()
                    .filter(|v| {
                        v[label]
                            .as_str()
                            .is_some_and(|title| title.to_lowercase() == name.to_lowercase())
                    })
                    .cloned(),
            );
            let Some(next) = page[next].as_str() else {
                break;
            };
            if !seen.insert(next.to_owned()) {
                return Err("Repeated cursor in search results.".into());
            }
            query[cursor] = json!(next);
        }
        choose(
            &named(&matches, name, &[label]),
            if kind == "id" { "item" } else { kind },
            label,
            kind,
        )
    }

    pub async fn resolve(&self, command: &str, input: &mut Value) -> Result<(), String> {
        if matches!(command, "files-send" | "files-review" | "files-list") {
            if input.get("machine").is_none() {
                input["machine"] = json!(
                    config::load_agent_config()
                        .map_err(|e| e.message)?
                        .ok_or("Give --machine or pair this machine first.")?
                        .machine_id
                );
            }
            if let Some(name) = input["to"].as_str().filter(|s| !config::is_uuid(s)) {
                input["to"] = self.ssh_machine(name).await?["machineId"].clone();
            }
        }
        if command == "projects-find"
            && ["path", "remote", "jira"]
                .iter()
                .all(|k| input.get(*k).is_none())
        {
            if input.get("machine").is_none() {
                return Ok(());
            }
            input["path"] = json!(folder()?);
        }
        if let Some(name) = input["machine"].as_str().filter(|s| !config::is_uuid(s)) {
            let machines = self.call("machines-list", json!({})).await?;
            input["machine"] = json!(choose(
                &named(rows(&machines, "machines")?, name, &["label"]),
                "machine",
                "label",
                "machineId"
            )?);
        }
        if matches!(command, "projects-show" | "problems-report") && input.get("project").is_none()
        {
            let found = self.find_here(&json!({"only":"projects"})).await?;
            let matches = rows(&found, "matches")?;
            if matches.is_empty() {
                return Err(if command == "projects-show" {
                    "No project includes this folder. Give a project name. Run fleetfrog projects to see yours."
                } else {
                    "No project includes this folder. Add --project <project>. Run fleetfrog projects to see yours."
                }
                .into());
            }
            input["project"] = json!(choose(
                &matches.iter().collect::<Vec<_>>(),
                "project",
                "name",
                "projectId"
            )?);
        }
        if let Some(name) = input["project"]
            .as_str()
            .filter(|s| !s.is_empty() && !config::is_uuid(s))
            && command != "projects-create"
        {
            let found = self.call("projects-list", json!({})).await?;
            input["project"] = json!(choose(
                &named(rows(&found, "projects")?, name, &["name"]),
                "project",
                "name",
                "projectId"
            )?);
        }
        if command == "repos-show" && input.get("repo").is_none() {
            let checkout = enclosing_checkout(&folder()?).await.ok_or(
                "This folder isn't in a repo. Give a repo name. Run fleetfrog repos to see yours.",
            )?;
            input["repo"] = json!(checkout.identity.key());
        }
        for key in ["repo", "key", "repository"] {
            if let Some(name) = input[key]
                .as_str()
                .filter(|s| !s.starts_with("remote:") && !s.starts_with("root:"))
            {
                if key == "repository" && (name.contains('/') || name.contains(':')) {
                    continue;
                }
                let all = self.call("repos-list", json!({})).await?;
                let all = rows(&all, "repositories")?;
                let mut found = named(all, name, &["label", "name"]);
                if found.is_empty() {
                    let keys = [
                        format!("remote:{name}"),
                        format!("remote:github.com/{name}"),
                    ];
                    found = keys
                        .iter()
                        .flat_map(|key| named(all, key, &["key"]))
                        .collect();
                }
                input[key] = json!(choose(&found, "repo", "label", "key")?);
            }
        }
        if let Some(name) = input["problem"].as_str().map(str::to_owned)
            && (!config::is_uuid(&name)
                || (command != "problems-list" && input.get("project").is_none()))
        {
            let mut query = json!({"limit":2147483647});
            if let Some(project) = input.get("project") {
                query["project"] = project.clone();
            }
            if command == "problems-list"
                && let Some(status) = input.get("status")
            {
                query["status"] = status.clone();
            }
            let list = self.call("problems-list", query).await?;
            let list = rows(&list, "problems")?;
            let labels = &["title", "problemId"];
            let mut matches = named(list, &name, labels);
            for problem in list {
                if let Some(merged) = problem["merged"].as_array()
                    && !named(merged, &name, labels).is_empty()
                    && !matches.contains(&problem)
                {
                    matches.push(problem);
                }
            }
            let id = choose(&matches, "problem", "title", "problemId")?;
            if command != "problems-list"
                && input.get("project").is_none()
                && let Some(row) = list.iter().find(|row| row["problemId"] == id)
            {
                input["project"] = row["projectId"].clone();
            }
            input["problem"] = json!(id);
        }
        if command.starts_with("library-")
            && let Some(name) = input["id"].as_str().filter(|s| !config::is_uuid(s))
        {
            input["id"] = json!(self.search_title("id", name, false).await?);
        }
        for key in ["session", "item", "replacement"] {
            if let Some(name) = input[key].as_str().filter(|s| !config::is_uuid(s)) {
                if command == "library-restore"
                    && (input["trash"] == true || input["version"].is_number())
                {
                    let trash = self.call("library-trashed", json!({})).await?;
                    let matching: Vec<_> = rows(&trash, "items")?
                        .iter()
                        .filter(|item| item["version"] == input["version"])
                        .cloned()
                        .collect();
                    input[key] = json!(choose(
                        &named(&matching, name, &["title"]),
                        "item",
                        "title",
                        "item"
                    )?);
                    continue;
                }
                input[key] = json!(
                    self.search_title(
                        if key == "session" { "session" } else { "item" },
                        name,
                        command == "library-restore"
                    )
                    .await?
                );
            }
        }
        if matches!(
            command,
            "projects-rename"
                | "projects-order-services"
                | "projects-edit-reference"
                | "projects-remove-reference"
                | "projects-edit-link"
                | "projects-unlink"
        ) {
            let link = !matches!(command, "projects-rename" | "projects-order-services");
            if input.get("revision").is_some()
                && (!link || input["linkId"].as_str().is_some_and(config::is_uuid))
            {
                return Ok(());
            }
            let project = self
                .call("projects-show", json!({"project":input["project"]}))
                .await?;
            let current = if link {
                let (kind, label) = if command.ends_with("reference") {
                    ("references", "label")
                } else {
                    ("links", "key")
                };
                let target = input["linkId"].as_str().unwrap_or_default();
                let links = rows(&project, kind)?;
                let mut found = named(links, target, &["linkId", label, "title"]);
                if found.is_empty() && label == "key" {
                    found = named(links, &format!("remote:github.com/{target}"), &["key"]);
                }
                if found.is_empty() && label == "key" {
                    let end = format!("/{}", target.to_lowercase());
                    found = links
                        .iter()
                        .filter(|link| {
                            link["key"]
                                .as_str()
                                .is_some_and(|key| key.to_lowercase().ends_with(&end))
                        })
                        .collect();
                }
                let id = choose(&found, "link", label, "linkId")?;
                input["linkId"] = json!(id);
                links
                    .iter()
                    .find(|r| r["linkId"] == id)
                    .ok_or("Missing link.")?
            } else {
                &project
            };
            if input.get("revision").is_none() {
                input["revision"] = current["revision"].clone();
            }
        }
        Ok(())
    }

    pub async fn find_here(&self, input: &Value) -> Result<Value, String> {
        let directory = folder()?;
        let mut query = input.clone();
        query["path"] = json!(directory);
        let found = self.call("projects-find", query.clone()).await?;
        if !rows(&found, "matches")?.is_empty() {
            return Ok(found);
        }
        if let Some(checkout) = enclosing_checkout(&directory).await
            && let crate::protocol::RepositoryIdentity::Remote { host, path } = checkout.identity
        {
            query.as_object_mut().unwrap().remove("path");
            query["remote"] = json!(format!("{host}/{path}"));
            return self.call("projects-find", query).await;
        }
        Ok(found)
    }
}
