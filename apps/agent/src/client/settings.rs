use super::{arguments::Request, connection::Account};
use serde_json::{Map, Value, json};
use std::io::{self, IsTerminal, Write};

fn invalid(message: &str) -> String {
    json!({"reason":"Invalid","message":message}).to_string()
}

fn spelling(key: &str) -> String {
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
        for key in ["area", "target"] {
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
                    | "folders"
                    | "update-agent"
                    | "forget"
            )
        ) && let Some(target) = query["target"].as_str()
            && (query["area"] != "update-agent" || target != "all")
        {
            let mut filter = json!({"machine":target});
            self.resolve("machines-show", &mut filter).await?;
            query["target"] = filter["machine"].take();
        }
        let area = args["area"].as_str().unwrap_or_default();
        let repo_action = matches!(
            area,
            "fetch"
                | "pull"
                | "clone"
                | "switch"
                | "stash"
                | "discard"
                | "inspect"
                | "archive"
                | "unarchive"
                | "restore"
                | "delete-branches"
                | "drop-stashes"
        );
        if repo_action && let Some(name) = query["target"].as_str() {
            query["target"] = json!(self.action_target(area, name).await?);
        }
        let mut page = self.call("actions-list", query.clone()).await?;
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
                }
                page["fields"] = json!(fields);
            }
            return Ok(page);
        }
        let inputs = inputs
            .ok_or("No changes available. Check the area and target with the list command.")?;
        let mut given = Map::new();
        if let Some(input) = args["input"].as_object() {
            for (key, v) in input {
                if given.insert(spelling(key), v.clone()).is_some() {
                    return Err(invalid("Give each setting once."));
                }
            }
        }
        for field in &request.paths {
            let (key, text) = field
                .split_once('=')
                .ok_or_else(|| invalid("Use field=value, for example github-seconds=1800."))?;
            if given.insert(key.to_owned(), json!(text)).is_some() {
                return Err(invalid("Give each setting once."));
            }
        }
        if repo_action && let Some(machine) = given.get("machine-id").and_then(Value::as_str) {
            let mut filter = json!({"machine":machine});
            self.resolve("machines-show", &mut filter).await?;
            given.insert("machine-id".to_owned(), filter["machine"].take());
        }
        if !fleet && given.is_empty() {
            return Err(invalid("Give at least one setting to change."));
        }
        if let Some(target) = query.get("target") {
            let name = match query["area"].as_str() {
                Some("machines" | "rescan" | "disk-use" | "folders" | "forget") => "machine-id",
                Some("trash" | "remove-worktree") => "inspection-id",
                Some("update-agent") => "target",
                _ if repo_action => "target",
                Some("batch") => "batch-id",
                Some("library-item") => "item",
                Some("prices") => "model",
                _ => return Err(invalid("Only machines and prices take --target.")),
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
            return Err(invalid(
                "Check the fields and required values with the list command.",
            ));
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
        if !request.yes && args.get("revision").is_none() {
            if !io::stdin().is_terminal() || !io::stderr().is_terminal() {
                return Err(invalid(
                    "Use --yes or --revision for a non-interactive change.",
                ));
            }
            eprint!(
                "Current values\n{:#}\nProposed change ({action})\n{input:#}\nApply this change? [y/N] ",
                page["current"]
            );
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
        let done = self
            .call(
                "actions-run",
                json!({"action":action,"revision":revision,"input":input}),
            )
            .await?;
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
    fn typed_settings_preserve_strings_that_look_like_resets_or_numbers() {
        let schema =
            json!({"properties":{"customName":{"anyOf":[{"type":"string"},{"type":"null"}]}}});
        for name in ["null", "123"] {
            let typed = json!({"customName":name});
            let fields = Map::from_iter([("custom-name".into(), json!(name))]);
            assert_eq!(changes(&schema, &fields, &typed), Some(typed));
        }
    }
}
