use super::{
    arguments::Request,
    connection::Account,
    page::{one_line, shell_word},
    terminal::Screen,
    views::action_detail as detail,
};
use serde_json::{Map, Value, json};
use std::io::{self, IsTerminal, Write};

fn invalid(message: &str) -> String {
    json!({"reason":"Invalid","message":message}).to_string()
}

pub fn spelling(key: &str) -> String {
    let mut name = String::new();
    for ch in key.chars() {
        if ch.is_ascii_uppercase() && !name.is_empty() {
            name.push('-');
        }
        name.push(ch.to_ascii_lowercase());
    }
    name
}

fn value(field: &Value, text: &str) -> Value {
    if field["type"] == "string" {
        return json!(text);
    }
    serde_json::from_str(text).unwrap_or_else(|_| json!(text))
}

fn archive_ids(text: &str) -> Result<Value, String> {
    let mut ids: Vec<String> = if text.trim_start().starts_with('[') {
        serde_json::from_str(text)
            .map_err(|_| invalid("Use archive IDs as JSON or separated by commas after ids=."))?
    } else {
        text.split(',')
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .collect()
    };
    let mut seen = std::collections::HashSet::new();
    ids.retain(|id| !id.trim().is_empty() && seen.insert(id.clone()));
    if ids.is_empty() {
        return Err(invalid(
            "Choose one or more archive IDs with ids=<id>,<id>. Run fleetfrog actions list delete-archive --target <machine> to see them.",
        ));
    }
    Ok(json!(ids))
}

fn changes(schema: &Value, given: &Map<String, Value>, typed: &Value) -> Option<Value> {
    let properties = schema.get("properties")?.as_object()?;
    let mut patch = Map::new();
    for (name, argument) in given {
        let (key, field) = properties.iter().find(|(key, _)| spelling(key) == *name)?;
        let next = match argument
            .as_str()
            .filter(|_| typed.get(key).is_none() && typed.get(name).is_none())
        {
            Some(text) => value(field, text),
            None => argument.clone(),
        };
        patch.insert(key.clone(), next);
    }
    if schema["required"].as_array().is_some_and(|keys| {
        keys.iter()
            .any(|key| !patch.contains_key(key.as_str().unwrap_or_default()))
    }) {
        return None;
    }
    Some(Value::Object(patch))
}

fn expected(inputs: &Map<String, Value>) -> String {
    let choices: Vec<String> = inputs
        .values()
        .filter_map(|schema| {
            let required = schema["required"].as_array();
            let fields = schema["properties"].as_object()?.keys().map(|key| {
                let needed = required.is_some_and(|keys| keys.iter().any(|name| name == key));
                if needed {
                    format!("{} (required)", spelling(key))
                } else {
                    spelling(key)
                }
            });
            Some(fields.collect::<Vec<_>>().join(", "))
        })
        .collect();
    format!(
        "A field is missing or doesn't fit. This takes {}.",
        choices.join(", or ")
    )
}

fn everything_ready(current: &Value, keys: &[&str], none: &str) -> Result<Value, String> {
    let ready: Vec<Value> = current
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| entry["blocked"].is_null())
        .map(|entry| {
            keys.iter()
                .map(|key| (key.to_string(), entry[key].clone()))
                .collect()
        })
        .collect();
    if ready.is_empty() {
        return Err(invalid(none));
    }
    Ok(Value::Array(ready))
}

fn one_ready(current: &Value, area: &str, target: &str, key: &str) -> Result<Value, String> {
    let ready: Vec<&Value> = current
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| entry.get("blocked").is_some_and(Value::is_null))
        .collect();
    let list = format!(
        "fleetfrog actions list {area} --target {}",
        shell_word(target)
    );
    match ready.as_slice() {
        [entry] => Ok(json!([{"machineId": entry["machineId"], key: entry[key]}])),
        [] => Err(invalid(&format!("Nothing is ready. Check with {list}."))),
        _ => {
            let choices = ready
                .iter()
                .map(|entry| {
                    let description = [
                        entry["machine"].as_str(),
                        entry["path"].as_str().or_else(|| entry["name"].as_str()),
                        entry["item"]["path"].as_str(),
                        entry["commit"]
                            .as_str()
                            .map(|sha| sha.get(..7).unwrap_or(sha)),
                        entry["trashedAt"].as_str(),
                    ]
                    .into_iter()
                    .flatten()
                    .map(one_line)
                    .collect::<Vec<_>>()
                    .join(" · ");
                    format!("  {description}")
                })
                .collect::<Vec<_>>()
                .join("\n");
            Err(invalid(&format!(
                "Several are ready. Choose one from {list}.\n{choices}"
            )))
        }
    }
}

impl Account {
    pub async fn settings(
        &self,
        mut request: Request,
        command: &super::arguments::Command,
    ) -> Result<Value, String> {
        let write = command.tool == "actions-run";
        let fleet = command.name.starts_with("actions-");
        let args = &mut request.input;
        let mut query = json!({});
        for key in [
            "area",
            "target",
            "kinds",
            "userIds",
            "machineIds",
            "repositoryKeys",
            "outcomes",
            "limit",
            "before",
        ] {
            if let Some(value) = args.get(key) {
                query[key] = value.clone();
            }
        }
        if matches!(
            query["area"].as_str(),
            Some(
                "machines"
                    | "rescan"
                    | "live"
                    | "hour"
                    | "day"
                    | "week"
                    | "disks"
                    | "disk-use"
                    | "disk-use-copies"
                    | "clear-build-files"
                    | "delete-archive"
                    | "restore-archive"
                    | "folders"
                    | "update-agent"
                    | "forget"
                    | "remove-machine"
            )
        ) && let Some(target) = query["target"].as_str()
            && (query["area"] != "update-agent" || target != "all")
        {
            let mut filter = json!({"machine":target});
            self.resolve("machines-show", &mut filter).await?;
            query["target"] = filter["machine"].take();
        }
        if matches!(
            query["area"].as_str(),
            Some("library-item" | "library-version")
        ) && query["target"].is_string()
        {
            let mut filter = json!({"item":query["target"]});
            self.resolve("library-show", &mut filter).await?;
            query["target"] = filter["item"].take();
        }
        let area = args["area"].as_str().unwrap_or_default();
        let repo_action = matches!(
            area,
            "fetch"
                | "pull"
                | "fast-forward"
                | "clone"
                | "switch"
                | "stash"
                | "discard"
                | "inspect"
                | "archive"
                | "unarchive"
                | "restore"
                | "empty-trash"
                | "delete-branches"
                | "drop-stashes"
        );
        if repo_action && let Some(name) = query["target"].as_str() {
            query["target"] = json!(self.action_target(area, name).await?);
        }
        if query.get("target").is_none() {
            match area {
                "batch" => {
                    return Err(invalid(
                        "Choose one with --target <batch-id>. Run fleetfrog actions activity to find it.",
                    ));
                }
                "share-archive" | "trash" | "delete-copy" => {
                    return Err(invalid(
                        "Check what the copy holds first, with fleetfrog actions inspect. Then give its inspection ID with --target.",
                    ));
                }
                "remove-worktree" => {
                    return Err(invalid(
                        "Check what the worktree holds first, with fleetfrog actions inspect. Then give its inspection ID with --target.",
                    ));
                }
                "library-item" | "library-version" => {
                    return Err(invalid("Choose a Library item with --target <item>."));
                }
                "delete-project" => {
                    return Err(invalid("Choose a project with --target <project-id>."));
                }
                "delete-record" | "problem" => {
                    return Err(invalid("Choose a problem with --target <problem-id>."));
                }
                "delete-session" | "move-session" => {
                    return Err(invalid("Choose a session with --target <session-id>."));
                }
                _ => {}
            }
        }
        if area == "pull"
            && (request
                .paths
                .iter()
                .any(|field| field.starts_with("machine-id="))
                || args["input"].get("machineId").is_some()
                || args["input"].get("machine-id").is_some())
        {
            query["cleanOnly"] = json!(true);
        }
        let reviewed_machine = if !write && !request.paths.is_empty() {
            let [field] = request.paths.as_slice() else {
                return Err(invalid("Give machine-id only once."));
            };
            let name = field
                .strip_prefix("machine-id=")
                .filter(|name| !name.is_empty())
                .ok_or_else(|| invalid("Give machine-id=<machine>."))?;
            if !query["target"]
                .as_str()
                .is_some_and(|target| target.starts_with("remote:") || target.starts_with("root:"))
            {
                return Err(invalid("Use machine-id with a repository target."));
            }
            let mut filter = json!({"machine":name});
            self.resolve("machines-show", &mut filter).await?;
            Some(filter["machine"].take())
        } else {
            None
        };
        let mut page = match self.call("actions-list", query.clone()).await {
            Err(error) if !fleet && query["area"].is_string() => {
                let all = self.call("actions-list", json!({})).await?;
                let known = all["areas"]
                    .as_array()
                    .is_some_and(|areas| areas.contains(&query["area"]));
                return Err(if known {
                    error
                } else {
                    invalid(
                        "There are no settings with that name. Run fleetfrog settings to see them all.",
                    )
                });
            }
            answer => answer?,
        };
        if let Some(machine) = reviewed_machine.as_ref().and_then(Value::as_str) {
            if let Some(copies) = page["current"].as_array_mut() {
                copies.retain(|copy| copy["machineId"] == machine);
            }
            if let Some(revision) = page["revision"].as_str() {
                page["revision"] = json!(format!("{machine}:{revision}"));
            }
            page["reviewedMachine"] = json!(machine);
        }
        if let Some(areas) = page["areas"].as_array_mut() {
            areas.retain(|a| command.fleet_areas.iter().any(|n| a == n) == fleet);
        }
        let inputs = page["inputs"].as_object();
        if !write {
            if let Some(inputs) = inputs {
                let mut fields = std::collections::BTreeSet::new();
                for schema in inputs.values() {
                    if let Some(properties) = schema["properties"].as_object() {
                        fields.extend(properties.keys().map(|key| spelling(key)));
                    }
                }
                if query["target"].is_string() {
                    if !repo_action {
                        fields.remove("machine-id");
                    }
                    fields.remove("model");
                    fields.remove("batch-id");
                    fields.remove("item");
                    fields.remove("inspection-id");
                    fields.remove("target");
                    fields.remove("project-id");
                    fields.remove("record-id");
                    fields.remove("problem");
                    fields.remove("session");
                }
                page["fields"] = json!(fields);
            }
            return Ok(page);
        }
        let inputs = inputs.ok_or(if area == "batch" {
            "Nothing is left to cancel."
        } else {
            "No changes available. Check the area and target with the list command."
        })?;
        let mut given = Map::new();
        if let Some(input) = args["input"].as_object() {
            for (key, v) in input {
                if given.insert(spelling(key), v.clone()).is_some() {
                    return Err(invalid("Give each setting once."));
                }
            }
        }
        for field in &request.paths {
            let (key, text) = field.split_once('=').ok_or_else(|| {
                invalid(if fleet {
                    "Use field=value, for example branch=main."
                } else {
                    "Use field=value, for example github-seconds=1800."
                })
            })?;
            if given.insert(key.to_owned(), json!(text)).is_some() {
                return Err(invalid("Give each setting once."));
            }
        }
        if area == "delete-archive"
            && let Some(Value::String(text)) = given.get("ids")
        {
            let ids = archive_ids(text)?;
            given.insert("ids".into(), ids);
        }
        if area == "delete-archive" && !given.contains_key("ids") {
            return Err(invalid(
                "Choose one or more archive IDs with ids=<id>,<id>. Run fleetfrog actions list delete-archive --target <machine> to see them.",
            ));
        }
        if repo_action && let Some(machine) = given.get("machine-id").and_then(Value::as_str) {
            let mut filter = json!({"machine":machine});
            self.resolve("machines-show", &mut filter).await?;
            given.insert("machine-id".to_owned(), filter["machine"].take());
        }
        let machine_pull = if area == "pull" {
            given.remove("machine-id")
        } else {
            None
        };
        let mut skipped = Vec::new();
        if let Some(machine) = &machine_pull {
            if given.contains_key("targets")
                || !query["target"].as_str().is_some_and(|target| {
                    target.starts_with("remote:") || target.starts_with("root:")
                })
            {
                return Err(invalid(
                    "Use machine-id with a repository target and without explicit targets.",
                ));
            }
            given.insert("clean-only".into(), json!(true));
            for copy in page["current"].as_array().into_iter().flatten() {
                if copy["machineId"] == *machine && !copy["blocked"].is_null() {
                    let reason = copy["blocked"]
                        .as_str()
                        .map_or_else(|| detail(&copy["blocked"]), str::to_owned);
                    skipped.push(json!({"path":copy["path"],"reason":reason}));
                }
            }
        }
        if area == "pull" && !given.contains_key("targets") {
            let copies = if let Some(machine) = &machine_pull {
                json!(
                    page["current"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|copy| { copy["machineId"] == *machine })
                        .collect::<Vec<_>>()
                )
            } else {
                page["current"].clone()
            };
            if !skipped.is_empty() && skipped.len() == copies.as_array().map_or(0, Vec::len) {
                return Ok(json!({"skipped":skipped}));
            }
            let ready = everything_ready(
                &copies,
                &["machineId", "repositoryKey", "path"],
                "None of these copies can be pulled. Run fleetfrog actions pull --target <target> to see why.",
            )?;
            given.insert("targets".into(), ready);
        }
        if area == "empty-trash" && !given.contains_key("items") {
            let ready = everything_ready(
                &page["current"],
                &["machineId", "item"],
                "None of these can be deleted now. Run fleetfrog actions empty-trash --target <target> to see why.",
            )?;
            given.insert("items".into(), ready);
        }
        if given.is_empty()
            && let Some(target) = args["target"].as_str()
        {
            let selection = match area {
                "archive" | "unarchive" => Some(("copies", "path")),
                "restore" => Some(("items", "item")),
                _ => None,
            };
            if let Some((field, key)) = selection {
                let chosen = one_ready(&page["current"], area, target, key)?;
                given.insert(field.into(), chosen);
            }
        }
        if !fleet && given.is_empty() {
            return Err(invalid("Give at least one setting to change."));
        }
        if let Some(target) = query.get("target") {
            let name = match query["area"].as_str() {
                Some(
                    "machines" | "rescan" | "disk-use" | "clear-build-files" | "folders" | "forget"
                    | "remove-machine",
                ) => "machine-id",
                Some("share-archive" | "trash" | "delete-copy" | "remove-worktree") => {
                    "inspection-id"
                }
                Some("delete-archive" | "restore-archive") => "target",
                Some("update-agent") => "target",
                _ if repo_action => "target",
                Some("batch") => "batch-id",
                Some("library-item" | "library-version") => "item",
                Some("delete-project") => "project-id",
                Some("delete-record") => "record-id",
                Some("delete-session" | "move-session") => "session",
                Some("problem") => "problem",
                Some("prices") => "model",
                _ => {
                    return Err(invalid("This area does not take --target."));
                }
            };
            if given
                .insert(name.into(), target.clone())
                .is_some_and(|v| v != *target)
            {
                return Err(invalid("The setting must belong to the selected target."));
            }
        }
        let mut candidates = inputs.iter().filter_map(|(action, schema)| {
            changes(schema, &given, &args["input"]).map(|patch| (action, patch))
        });
        let Some((action, input)) = candidates.next() else {
            return Err(invalid(&expected(inputs)));
        };
        if candidates.next().is_some() {
            return Err(invalid(
                "These fields match more than one change. Specify the remaining fields.",
            ));
        }
        let revision = args["revision"]
            .as_str()
            .or_else(|| page["revision"].as_str())
            .ok_or("No settings revision available.")?;
        let revision = machine_pull
            .as_ref()
            .and_then(Value::as_str)
            .and_then(|machine| {
                revision
                    .split_once(':')
                    .and_then(|(reviewed, value)| (reviewed == machine).then_some(value))
            })
            .unwrap_or(revision);
        if !request.yes && args.get("revision").is_none() {
            if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
                return Err(invalid(
                    "Use --yes or --revision for a non-interactive change.",
                ));
            }
            if let Some(screen) = Screen::of(&io::stderr()) {
                let names = if repo_action {
                    self.machine_names().await
                } else {
                    Value::Null
                };
                let review = super::views::settings::review(
                    &screen,
                    area,
                    &page,
                    &input,
                    &json!({"machineNames":names,"action":action}),
                );
                eprint!("{} [y/N] ", review.trim_end());
            }
            io::stderr()
                .flush()
                .map_err(|_| "Cannot show the change.")?;
            let mut answer = String::new();
            io::stdin()
                .read_line(&mut answer)
                .map_err(|_| "Could not read confirmation.")?;
            if !matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
                return Ok(json!({"changed":false}));
            }
        }
        let mut done = self
            .call(
                "actions-run",
                json!({"action":action,"revision":revision,"input":input}),
            )
            .await?;
        if !skipped.is_empty() {
            done["skipped"] = json!(skipped);
        }
        match done["result"]["inspectionId"].as_str() {
            Some(id) => self.finished_inspection(id).await,
            None => Ok(done),
        }
    }

    async fn finished_inspection(&self, id: &str) -> Result<Value, String> {
        loop {
            let mut page = self
                .call("actions-list", json!({"area":"inspection","target":id}))
                .await?;
            if page["current"]["state"] != "Checking" {
                if page["current"]["state"] == "Failed" {
                    return Err(json!({
                        "reason": "Failed",
                        "message": page["current"]["message"],
                        "inspectionId": id,
                    })
                    .to_string());
                }
                page["inspectionId"] = json!(id);
                page.as_object_mut().map(|page| page.remove("areas"));
                return Ok(page);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_single_ready_trash_item_keeps_its_exact_identity() {
        let item =
            json!({"_tag": "Stash", "path": "/repo", "ref": "refs/fleetfrog/stashes/example"});
        let current = json!([
            {"machineId": "m1", "blocked": "offline", "item": {"_tag": "Checkout", "id": "other"}},
            {"machineId": "m2", "blocked": null, "item": item},
        ]);

        assert_eq!(
            one_ready(&current, "restore", "orchard", "item").unwrap(),
            json!([{"machineId": "m2", "item": item}]),
        );
    }

    #[test]
    fn delete_archive_takes_one_or_more_ids_and_rejects_an_empty_list() {
        assert_eq!(archive_ids("a").unwrap(), json!(["a"]));
        assert_eq!(archive_ids(" a, b ,a ").unwrap(), json!(["a", "b"]));
        assert_eq!(archive_ids(r#"["a","b"]"#).unwrap(), json!(["a", "b"]));
        assert!(archive_ids("").is_err());
        assert!(archive_ids(" , ").is_err());
        assert!(archive_ids("[]").is_err());
    }

    #[test]
    fn typed_settings_preserve_strings_that_look_like_resets_or_numbers() {
        let schema =
            json!({"properties":{"customName":{"anyOf":[{"type":"string"},{"type":"null"}]}}});
        for name in ["null", "123"] {
            let typed = json!({"customName":name});
            let fields = Map::from_iter([("custom-name".into(), json!(name))]);
            assert_eq!(changes(&schema, &fields, &typed), Some(typed));
        }
    }

    #[test]
    fn library_version_takes_a_whole_number_as_a_field_value() {
        let schema = json!({
            "properties": {
                "item": {"type": "string"},
                "version": {"type": "integer"},
                "reason": {"type": "string"}
            },
            "required": ["item", "version"]
        });
        let given = Map::from_iter([
            ("item".into(), json!("i-1")),
            ("version".into(), json!("2")),
            ("reason".into(), json!("Old draft")),
        ]);
        assert_eq!(
            changes(&schema, &given, &Value::Null),
            Some(json!({"item": "i-1", "version": 2, "reason": "Old draft"}))
        );
    }
}
