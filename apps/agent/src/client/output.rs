use serde_json::Value;
use std::fmt::Write;

fn clean(text: &str) -> String {
    text.chars()
        .filter(|ch| !ch.is_control() || matches!(ch, '\n' | '\t'))
        .collect()
}

fn label(name: &str) -> String {
    let mut text = String::new();
    for (index, ch) in name.chars().enumerate() {
        if index == 0 {
            text.extend(ch.to_uppercase());
        } else if ch.is_ascii_uppercase() {
            text.push(' ');
            text.push(ch.to_ascii_lowercase());
        } else {
            text.push(ch);
        }
    }
    text.replace(" id", " ID")
}

fn cell(value: &Value) -> String {
    match value {
        Value::String(s) => clean(s),
        Value::Null => String::new(),
        Value::Bool(true) => "yes".into(),
        Value::Bool(false) => "no".into(),
        _ => value.to_string(),
    }
}

fn table(out: &mut String, items: &[Value], indent: &str, name: &str) -> bool {
    if name == "items" && items.iter().any(|i| i["match"].is_object()) {
        return false;
    }
    if !matches!(
        name,
        "projects"
            | "machines"
            | "repositories"
            | "items"
            | "sessions"
            | "matches"
            | "pullRequests"
            | "hits"
    ) {
        return false;
    }
    if items.iter().any(|item| item.get("blocked").is_some())
        || (name == "repositories" && items.iter().any(|r| r.get("copies").is_some()))
        || (name == "matches" && items.iter().any(|r| r.get("records").is_some()))
    {
        return false;
    }
    if name == "machines"
        && items
            .iter()
            .any(|row| row["usage"].is_object() || row["system"].is_object())
    {
        return false;
    }
    let Some(first) = items.first().and_then(Value::as_object) else {
        return false;
    };
    let mut keys = Vec::new();
    for key in [
        "name",
        "label",
        "title",
        "area",
        "status",
        "online",
        "connection",
        "tool",
        "snippet",
        "number",
        "url",
        "kind",
        "version",
        "problemId",
        "agent",
        "model",
        "projectName",
        "updatedAt",
        "revision",
        "projectId",
        "machineId",
        "item",
        "session",
        "key",
        "problem",
        "linkId",
    ] {
        if first.contains_key(key)
            && items
                .iter()
                .all(|item| item.is_object() && !item[key].is_object() && !item[key].is_array())
        {
            keys.push(key);
        }
    }
    if keys.is_empty() {
        return false;
    }
    if items.len() == 1 && first.len() > keys.len() {
        return false;
    }
    let mut rows = vec![keys.iter().map(|key| label(key)).collect::<Vec<_>>()];
    for value in items {
        rows.push(
            keys.iter()
                .map(|key| cell(&value[key]).replace(['\n', '\t'], " "))
                .collect(),
        );
    }
    let widths: Vec<_> = (0..keys.len())
        .map(|i| {
            rows.iter()
                .map(|row| row[i].chars().count())
                .max()
                .unwrap_or(0)
        })
        .collect();
    for row in rows {
        out.push_str(indent);
        for (i, text) in row.iter().enumerate() {
            if i + 1 == keys.len() {
                out.push_str(text);
            } else {
                let _ = write!(out, "{text:width$}  ", width = widths[i]);
            }
        }
        out.push('\n');
    }
    true
}

fn render(out: &mut String, value: &Value, indent: &str, name: &str) {
    match value {
        Value::Object(fields) => {
            for (key, child) in fields {
                if key == "inputs" && fields.contains_key("fields") {
                    continue;
                }
                if child.is_null() {
                    continue;
                }
                let title = label(&clean(key));
                if child.is_object() || child.is_array() {
                    let _ = writeln!(out, "{indent}{title}");
                    render(out, child, &format!("{indent}  "), key);
                } else {
                    let _ = writeln!(out, "{indent}{title}  {}", cell(child));
                }
            }
        }
        Value::Array(items) => {
            if items.is_empty() {
                let _ = writeln!(out, "{indent}No results.");
            } else if !table(out, items, indent, name) {
                for (i, item) in items.iter().enumerate() {
                    if i > 0 && item.is_object() {
                        out.push('\n');
                    }
                    render(out, item, indent, "");
                }
            }
        }
        _ => {
            let _ = writeln!(out, "{indent}{}", cell(value));
        }
    }
}

pub fn text(value: &Value) -> String {
    let mut out = String::new();
    render(&mut out, value, "", "");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn clone_choices_show_the_keys_roots_and_blockers_for_every_target() {
        let output = text(&json!({"current":{
            "repositories":[
                {"name":"Orchard","repositoryKey":"remote:example.test/orchard","blocked":null},
                {"name":"Pond","repositoryKey":"remote:example.test/pond","blocked":"Missing source"}
            ],
            "machines":[
                {"name":"One","machineId":"1","roots":["/work/one"],"blocked":null},
                {"name":"Two","machineId":"2","roots":["/work/two"],"blocked":"Offline"}
            ]
        }}));
        for detail in [
            "remote:example.test/orchard",
            "remote:example.test/pond",
            "Missing source",
            "/work/one",
            "/work/two",
            "Offline",
        ] {
            assert!(output.contains(detail), "{output}");
        }
    }

    #[test]
    fn a_file_match_shows_the_matching_version_even_when_several_items_contain_it() {
        let output = text(
            &json!({"items":[{"title":"Roof","version":4,"match":{"version":1}},{"title":"Floor","version":6,"match":{"version":2}}]}),
        );
        assert!(output.contains("Version  1"));
        assert!(output.contains("Version  2"));
    }

    #[test]
    fn lists_have_a_heading_and_no_terminal_control_sequences() {
        let projects = json!({"projects":[{"name":"Pond","projectId":"123"},{"name":"Rain\u{1b}[0m","projectId":"456"}]});
        let output = text(&projects);
        assert!(output.contains("Project ID"));
        assert!(output.contains("Pond"));
        assert!(output.contains("456"));
        assert!(!output.contains('\u{1b}'));
    }
}
