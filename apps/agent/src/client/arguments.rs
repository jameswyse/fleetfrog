use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, IsTerminal};

#[derive(Deserialize)]
pub struct Command {
    #[serde(default)]
    pub hidden: bool,
    pub name: String,
    #[serde(default, rename = "fleetAreas")]
    pub fleet_areas: Vec<String>,
    pub tool: String,
    pub positions: Vec<String>,
    pub summary: String,
    pub fields: Vec<Field>,
}

#[derive(Deserialize)]
pub struct Field {
    #[serde(default)]
    pub hidden: bool,
    pub key: String,
    pub flag: String,
    pub kind: String,
    pub options: Option<Vec<String>>,
    pub minimum: Option<i64>,
    pub maximum: Option<i64>,
    #[serde(default)]
    pub generate: bool,
    #[serde(default)]
    pub nullable: bool,
    #[serde(default)]
    pub required: bool,
}

pub fn commands() -> Vec<Command> {
    serde_json::from_str(include_str!("commands.json")).expect("generated FleetFrog commands")
}

pub fn default_verb(group: &str) -> &'static str {
    match group {
        "library" => "search",
        "usage" | "limits" | "insights" | "skills" => "show",
        "agent" => "status",
        _ => "list",
    }
}

impl Field {
    fn parse(&self, text: &str) -> Result<Value, String> {
        if text == "null" && self.nullable {
            return Ok(Value::Null);
        }
        if let Some(options) = &self.options
            && !options.iter().any(|option| option == text)
        {
            return Err(format!(
                "Choose one of {} for --{}.",
                options.join(", "),
                self.flag
            ));
        }
        match self.kind.as_str() {
            "integer" => {
                let n = text
                    .parse::<i64>()
                    .map_err(|_| format!("Use a whole number for --{}.", self.flag))?;
                if let Some(min) = self.minimum
                    && n < min
                {
                    return Err(format!("Use at least {min} for --{}.", self.flag));
                }
                if let Some(max) = self.maximum
                    && n > max
                {
                    return Err(format!("Use at most {max} for --{}.", self.flag));
                }
                Ok(json!(n))
            }
            "boolean" => text
                .parse::<bool>()
                .map(Value::Bool)
                .map_err(|_| format!("Choose true or false for --{}.", self.flag)),
            "ids" => Ok(Value::Array(
                text.split(',')
                    .map(str::trim)
                    .map(|id| {
                        if self.key == "projects" && id == "null" {
                            Value::Null
                        } else {
                            json!(id)
                        }
                    })
                    .collect(),
            )),
            "steps" => serde_json::from_str::<Value>(text)
                .ok()
                .filter(Value::is_array)
                .ok_or_else(|| "Give --steps a JSON array of changes.".to_owned()),
            "json" => serde_json::from_str::<Value>(text)
                .ok()
                .filter(Value::is_object)
                .ok_or_else(|| format!("Use a JSON object for --{}.", self.flag)),
            _ => Ok(json!(text)),
        }
    }
}

fn is_option(word: &str) -> bool {
    word.strip_prefix("--")
        .is_some_and(|name| name.starts_with(|first: char| first.is_ascii_alphabetic()))
}

fn local_zone() -> Option<String> {
    let tz = std::env::var("TZ").ok();
    let zone = tz
        .as_deref()
        .map(|v| v.trim_start_matches(':'))
        .unwrap_or("/etc/localtime");
    if matches!(zone, "" | "UTC0") {
        return Some("UTC".into());
    }
    if !zone.starts_with('/') {
        return Some(zone.to_owned());
    }
    std::fs::canonicalize(zone)
        .ok()
        .and_then(|path| {
            path.to_str()?
                .split_once("zoneinfo/")
                .map(|(_, zone)| zone.to_owned())
        })
        .or_else(|| {
            (zone == "/etc/localtime")
                .then(|| std::fs::read_to_string("/etc/timezone").ok())?
                .map(|s| s.trim().to_owned())
                .filter(|name| !name.is_empty())
        })
}

#[derive(Clone)]
pub struct Request {
    pub input: Value,
    pub paths: Vec<String>,
    pub yes: bool,
}

impl Command {
    pub fn positional(&self, key: &str) -> bool {
        self.positions.iter().any(|name| name == key)
    }

    pub fn placeholder<'a>(&self, field: &'a Field) -> &'a str {
        match (self.name.as_str(), field.key.as_str()) {
            ("projects-order-services", "linkIds") => "link-id,...",
            ("projects-rename", "name") => "new-name",
            ("projects-link", "key") => "repo",
            ("projects-edit-link" | "projects-unlink", "linkId") => "repo",
            ("projects-edit-reference" | "projects-remove-reference", "linkId") => "label",
            ("library-save" | "files-send" | "files-review", "files") => "files...",
            ("sessions-search", "text") => "words",
            _ => &field.flag,
        }
    }

    pub fn required(&self, field: &Field) -> bool {
        match (self.name.as_str(), field.key.as_str()) {
            ("files-send" | "files-review" | "files-list", "machine") => false,
            ("machines-show", "machine")
            | ("settings-set" | "actions-run", "area")
            | ("actions-run", "target") => true,
            ("projects-show" | "problems-report" | "problems-fix", "project")
            | ("settings-set" | "actions-run", "input") => false,
            _ => field.required,
        }
    }

    pub fn parse(&self, args: &[String]) -> Result<Request, String> {
        let mut input = json!({});
        let mut paths = Vec::new();
        let mut yes = false;
        let mut positions = self.positions.iter();
        let mut positional_query = false;
        let mut args = args.iter().peekable();
        let mut flags = true;
        while let Some(arg) = args.next() {
            if flags && arg == "--" {
                flags = false;
                continue;
            }
            if flags && arg.starts_with('-') {
                if matches!(self.name.as_str(), "settings-set" | "actions-run")
                    && matches!(arg.as_str(), "-y" | "--yes")
                    && !yes
                {
                    yes = true;
                    continue;
                }
                let (name, value) = arg
                    .split_once('=')
                    .map_or((arg.as_str(), None), |(name, v)| (name, Some(v)));
                let flag = name
                    .strip_prefix("--")
                    .ok_or("That option isn't available here.")?;
                let field = self
                    .fields
                    .iter()
                    .find(|f| f.flag == flag)
                    .ok_or("Unknown option.")?;
                if input.get(&field.key).is_some() {
                    return Err(format!("Give {name} only once."));
                }
                let value = match value {
                    Some(text) => text,
                    None if field.kind == "boolean"
                        && !args
                            .peek()
                            .is_some_and(|next| matches!(next.as_str(), "true" | "false")) =>
                    {
                        "true"
                    }
                    None => args
                        .next()
                        .filter(|next| !is_option(next))
                        .ok_or_else(|| format!("Give a value for {name}."))?,
                };
                input[&field.key] = field.parse(value)?;
            } else if matches!(
                self.name.as_str(),
                "files-send" | "files-review" | "library-save"
            ) {
                paths.push(arg.clone());
            } else if let Some(key) = positions.find(|key| {
                input.get(key.as_str()).is_none()
                    && !(self.name == "library-download" && input.get("item").is_some())
            }) {
                let field = self
                    .fields
                    .iter()
                    .find(|field| field.key == *key)
                    .ok_or("Missing command definition.")?;
                positional_query = key == "query";
                input[key] = field.parse(arg)?;
            } else if matches!(self.name.as_str(), "settings-set" | "actions-run")
                || (self.name == "actions-list"
                    && input["area"] == "pull"
                    && arg.starts_with("machine-id="))
                || (matches!(self.name.as_str(), "library-download" | "skills-write")
                    && paths.is_empty())
            {
                paths.push(arg.clone());
            } else {
                return Err("That's more than this command takes. Put quotes around a name that has spaces.".into());
            }
        }
        if matches!(self.name.as_str(), "files-send" | "files-review") && !paths.is_empty() {
            if input.get("files").is_some() {
                return Err("Give the files only once.".into());
            }
            input["files"] = json!(paths);
        }
        for field in &self.fields {
            if let Some(value) = input.get(&field.key) {
                if (field.generate || (field.key == "startedBy" && !value.is_null()))
                    && !value.as_str().is_some_and(crate::config::is_uuid)
                {
                    return Err(format!("{}: Expected a UUID.", field.flag));
                }
                continue;
            }
            if (field.key == "note"
                && self.name == "library-save"
                && (input.get("title").is_some() || input.get("item").is_some()))
                || (field.key == "id"
                    && input.get("item").is_some()
                    && matches!(self.name.as_str(), "library-show" | "library-download"))
            {
                continue;
            }
            if field.generate {
                input[&field.key] = json!(crate::actions::trash::random_uuid());
            } else if self.required(field)
                && !(matches!(field.key.as_str(), "files" | "text") && !paths.is_empty())
            {
                return Err(if self.positional(&field.key) {
                    format!("Give a value for <{}>.", self.placeholder(field))
                } else {
                    format!("Missing --{}.", field.flag)
                });
            }
        }
        if self.name == "settings-set"
            && input["area"] == "machines"
            && input.get("target").is_none()
        {
            return Err("Choose a machine with --target.".into());
        }
        if self.name == "actions-run" && input["area"] == "cancel" {
            input["area"] = json!("batch");
        }
        if !self.fleet_areas.is_empty()
            && let Some(area) = input["area"].as_str()
            && self.name.starts_with("actions-") != self.fleet_areas.iter().any(|a| a == area)
        {
            return Err(
                "Use actions for repos and machines, or settings for dashboard preferences.".into(),
            );
        }
        if self.name == "library-save"
            && input.get("item").is_none()
            && input.get("expectedVersion").is_some()
        {
            return Err(
                "Give --item and --expected-version together, using the version you edited.".into(),
            );
        }
        if self.name == "library-save"
            && input.get("item").is_some()
            && input.get("expectedVersion").is_none()
            && (!io::stdin().is_terminal() || !io::stderr().is_terminal())
        {
            return Err(
                "Give --expected-version with --item, using the version you edited.".into(),
            );
        }
        if self.name == "library-save" {
            super::library::check_save_path(&input, &paths)?;
        }
        if positional_query
            && matches!(self.name.as_str(), "library-search" | "library-list")
            && ["folder", "archived", "before"]
                .iter()
                .any(|key| input.get(key).is_some())
            && input.get("text").is_none()
            && let Some(query) = input.as_object_mut().and_then(|args| args.remove("query"))
        {
            input["text"] = query;
        }
        let uses_days = matches!(
            self.name.as_str(),
            "usage-show" | "insights-show" | "insights-failures"
        ) || input.get("from").is_some()
            || input.get("to").is_some()
            || input.get("activeFrom").is_some()
            || input.get("activeTo").is_some();
        if uses_days
            && self.fields.iter().any(|f| f.key == "timeZone")
            && input.get("timeZone").is_none()
        {
            input["timeZone"] = json!(local_zone().ok_or("Cannot determine the local time zone. Supply --time-zone, for example Australia/Brisbane.")?);
        }
        if self.name == "sessions-show" && input.get("offset").is_none() {
            input["complete"] = json!(true);
        }
        Ok(Request { input, paths, yes })
    }
}
