use super::page::{clean, one_line};
use serde_json::Value;
use std::fmt::Write;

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
        Value::String(s) => one_line(s),
        Value::Null => String::new(),
        Value::Bool(true) => "yes".into(),
        Value::Bool(false) => "no".into(),
        _ => value.to_string(),
    }
}

fn render(out: &mut String, value: &Value, indent: &str) {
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
                    render(out, child, &format!("{indent}  "));
                } else {
                    let _ = writeln!(out, "{indent}{title}  {}", cell(child));
                }
            }
        }
        Value::Array(items) => {
            if items.is_empty() {
                let _ = writeln!(out, "{indent}No results.");
            } else {
                for (i, item) in items.iter().enumerate() {
                    if i > 0 && item.is_object() {
                        out.push('\n');
                    }
                    render(out, item, indent);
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
    render(&mut out, value, "");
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
    fn lists_show_every_field_and_no_terminal_control_sequences() {
        let projects = json!({"projects":[{"name":"Pond","projectId":"123","harvest":"pears"},{"name":"Rain\u{1b}[0m","projectId":"456"}]});
        let output = text(&projects);
        assert!(output.contains("Project ID"));
        assert!(output.contains("Pond"));
        assert!(output.contains("456"));
        assert!(output.contains("Harvest  pears"));
        assert!(!output.contains('\u{1b}'));
    }
}
