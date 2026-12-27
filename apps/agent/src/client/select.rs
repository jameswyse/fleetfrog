use super::connection::Account;
use crate::{config, git};
use serde_json::{Value, json};

fn rows<'a>(value: &'a Value, key: &str) -> Result<&'a [Value], String> {
    value[key]
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| format!("The hub didn't return {key}."))
}

fn choose<'a>(
    items: impl Iterator<Item = &'a Value>,
    kind: &str,
    name: &str,
    id: &str,
) -> Result<String, String> {
    let candidates: Vec<_> = items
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
        [] => Err(format!(
            "No matching {kind}. Use its ID or check your access."
        )),
        [(_, key)] => Ok(key.to_string()),
        _ => {
            let list = candidates
                .iter()
                .map(|(label, key)| {
                    format!("  {label}  {key}")
                        .chars()
                        .filter(|c| !c.is_control())
                        .collect::<String>()
                })
                .collect::<Vec<_>>()
                .join("\n");
            Err(format!(
                "More than one {kind} matches. Choose an ID.\n{list}"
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
                | "delete-branches"
                | "drop-stashes"
        );
        if (name == "all" && (accepts_machine || area == "clone"))
            || (accepts_machine && config::is_uuid(name))
            || name.starts_with("remote:")
            || name.starts_with("root:")
        {
            return Ok(name.to_owned());
        }
        let repos = self.call("actions-list", json!({"area":area})).await?;
        let mut candidates = Vec::new();
        for repo in rows(&repos, "current")? {
            if (repo["label"] == name || repo["name"] == name)
                && let Some(key) = repo["key"].as_str()
            {
                candidates.push((repo["label"].as_str().unwrap_or(name), key));
            }
        }
        if !accepts_machine {
            return choose_pair(&candidates, "repo");
        }
        let machines = self.call("actions-list", json!({"area":"rescan"})).await?;
        for machine in rows(&machines, "current")? {
            if machine["name"] == name
                && let Some(id) = machine["machineId"].as_str()
            {
                candidates.push((name, id));
            }
        }
        choose_pair(&candidates, "repo or machine")
    }

    async fn search_title(&self, kind: &str, name: &str, archived: bool) -> Result<String, String> {
        let (tool, key) = if kind == "item" {
            ("library-search", "items")
        } else {
            ("sessions-list", "sessions")
        };
        let mut query = json!({});
        if name.chars().count() >= 3 {
            query["text"] = json!(name);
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
                    .filter(|v| v["title"] == name)
                    .cloned(),
            );
            let Some(next) = page["before"].as_str() else {
                break;
            };
            if !seen.insert(next.to_owned()) {
                return Err("Repeated cursor in search results.".into());
            }
            query["before"] = json!(next);
        }
        choose(matches.iter(), kind, "title", kind)
    }

    pub async fn resolve(&self, command: &str, input: &mut Value) -> Result<(), String> {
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
                rows(&machines, "machines")?
                    .iter()
                    .filter(|m| m["label"] == name),
                "machine",
                "label",
                "machineId"
            )?);
        }
        if matches!(command, "projects-show" | "problems-list") && input.get("project").is_none() {
            let found = self.find_here(&json!({"only":"projects"})).await?;
            input["project"] = json!(choose(
                rows(&found, "matches")?.iter(),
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
            let found = self.call("projects-list", json!({"name":name})).await?;
            input["project"] = json!(choose(
                rows(&found, "projects")?
                    .iter()
                    .filter(|p| p["name"] == name),
                "project",
                "name",
                "projectId"
            )?);
        }
        if command == "repos-show" && input.get("repo").is_none() {
            let checkout = enclosing_checkout(&folder()?)
                .await
                .ok_or("No repo in this folder. Give a repo name or key.")?;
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
                input[key] = json!(choose(
                    rows(&all, "repositories")?
                        .iter()
                        .filter(|r| r["label"] == name
                            || r["name"] == name
                            || r["key"]
                                .as_str()
                                .is_some_and(|s| s.strip_prefix("remote:") == Some(name))),
                    "repo",
                    "label",
                    "key"
                )?);
            }
        }
        if let Some(title) = input["problem"]
            .as_str()
            .filter(|name| !config::is_uuid(name))
        {
            let list = self
                .call(
                    "problems-list",
                    json!({"project":input["project"],"limit":2147483647}),
                )
                .await?;
            input["problem"] = json!(choose(
                rows(&list, "problems")?
                    .iter()
                    .filter(|row| row["title"] == title),
                "problem",
                "title",
                "problemId"
            )?);
        }
        for key in ["session", "item", "replacement"] {
            if let Some(name) = input[key].as_str().filter(|s| !config::is_uuid(s)) {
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
                | "projects-edit-reference"
                | "projects-remove-reference"
                | "projects-edit-link"
                | "projects-unlink"
        ) {
            let link = command != "projects-rename";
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
                let target = &input["linkId"];
                let links = rows(&project, kind)?;
                let id = choose(
                    links.iter().filter(|r| {
                        r["linkId"] == *target || r[label] == *target || r["title"] == *target
                    }),
                    "link",
                    label,
                    "linkId",
                )?;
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
