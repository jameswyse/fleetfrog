use super::page::shell_word;
use serde_json::Value;
use std::io::{self, IsTerminal, Write};
use std::sync::{Mutex, OnceLock};

static FOR_PERSON: OnceLock<bool> = OnceLock::new();
static KEPT: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn start(json: bool) {
    let _ = FOR_PERSON.set(!json && io::stdout().is_terminal() && io::stderr().is_terminal());
}

pub fn for_person() -> bool {
    FOR_PERSON.get().copied().unwrap_or(false)
}

pub fn keep(ids: &Value, options: Vec<(String, &Value)>, replaced: Vec<(&str, &str)>) {
    if !for_person() {
        let _ = writeln!(io::stderr(), "{ids}");
        return;
    }
    if let Ok(mut kept) = KEPT.lock() {
        *kept = options
            .iter()
            .map(|(flag, value)| {
                let text = value
                    .as_str()
                    .map_or_else(|| value.to_string(), str::to_owned);
                format!("--{flag} {}", shell_word(&text))
            })
            .chain(
                replaced
                    .iter()
                    .map(|(name, id)| format!("{id} in place of {}", shell_word(name))),
            )
            .collect();
    }
}

pub fn hint(problem: &Value) -> Option<String> {
    let refused = !matches!(
        problem["reason"].as_str(),
        Some("Failed" | "Unavailable" | "InternalError" | "ProjectNotVisible")
    ) && problem["outcome"] != "Unknown";
    let kept = KEPT.lock().ok()?;
    (!refused && !kept.is_empty()).then(|| {
        format!(
            "To try again without doing it twice, run the same command with {}.",
            kept.join(", ")
        )
    })
}
