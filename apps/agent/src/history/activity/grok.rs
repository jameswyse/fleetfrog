use std::collections::HashMap;

use serde_json::Value;

use super::super::content::identifier;
use super::super::grok::{Run, Session};
use super::super::grok_calls::{Finished, RecordedCall, RecordedCalls, first};
use super::{Emitted, Fact, Files, Outcome, Settings, shortened};

#[derive(Default)]
pub(in super::super) struct Reader {
    events: HashMap<String, u64>,
}

fn outcome(result: &Value) -> Outcome {
    let error = &result["error"];

    if error.is_null() && result["status"] == "success" {
        return if result["value"]["exitCode"].as_i64().unwrap_or(0) == 0 {
            Outcome::Ok
        } else {
            Outcome::Failed
        };
    }

    let message = error["message"]
        .as_str()
        .or(result["status"].as_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mentions = |words: &[&str]| words.iter().any(|word| message.contains(word));

    if mentions(&["timed out", "timeout"]) {
        Outcome::TimedOut
    } else if mentions(&["cancelled", "canceled", "interrupted", "aborted"]) {
        Outcome::Cancelled
    } else if mentions(&["denied", "rejected", "not allowed"]) {
        Outcome::Denied
    } else {
        Outcome::Failed
    }
}

fn changed_files(arguments: &Value, value: &Value) -> Option<Vec<Value>> {
    let mut files = Files::default();
    let lines = |name: &str| value[name].as_u64();

    if let Some(path) = arguments["path"].as_str()
        && (lines("linesAdded").is_some() || lines("linesRemoved").is_some())
    {
        files.add(
            path,
            lines("linesAdded").unwrap_or(0),
            lines("linesRemoved").unwrap_or(0),
        );
    }
    files.into_option()
}

fn target(arguments: &Value) -> Option<String> {
    first(
        arguments,
        &[
            "command",
            "globPattern",
            "glob_pattern",
            "pattern",
            "path",
            "query",
        ],
    )
    .as_str()
    .map(shortened)
}

impl Reader {
    pub(in super::super) fn visit(&mut self, emitted: &Emitted) {
        self.events.extend(
            emitted
                .calls
                .iter()
                .map(|call| (call.id.clone(), call.event)),
        );
    }

    pub(in super::super) fn finish(
        self,
        session: &Session,
        recorded: &RecordedCalls,
        facts: &mut Vec<Value>,
    ) {
        let mut settings = Settings::default();

        for run in &session.runs {
            let at = run.started.or(run.finished);

            if run.effort.is_some()
                && settings.effort != run.effort
                && let Some(at) = at
            {
                settings.effort.clone_from(&run.effort);
                facts.push(settings.fact(at).into_value());
            }
            if let Some(id) = &run.id {
                facts.extend(
                    recorded
                        .of_run(id)
                        .filter_map(|call| self.tool(call))
                        .map(Fact::into_value),
                );
                facts.push(turn(run, id).into_value());
            }
        }
    }

    fn tool(&self, call: &RecordedCall) -> Option<Fact> {
        let Finished { at, result } = call.finished.as_ref()?;
        let (value, arguments) = (&result["value"], &call.arguments);
        let is_shown = call.shown_as.is_some();
        let key = call.shown_as.as_ref().unwrap_or(&call.id);

        Some(
            Fact::new("tool", key, call.started)
                .with("event", self.events.get(key))
                .time("until", *at)
                .with("turn", &call.run)
                .outcome(outcome(result))
                .exit_code(value["exitCode"].as_i64())
                .flag(
                    "shortened",
                    value["clientTruncated"] == true || value["ripgrepTruncated"] == true,
                )
                .with("files", changed_files(arguments, value))
                .with("name", identifier(&call.name).filter(|_| !is_shown))
                .with("target", (!is_shown).then(|| target(arguments)).flatten()),
        )
    }
}

fn turn(run: &Run, id: &str) -> Fact {
    let outcome = match run.status.as_deref() {
        Some("FINISHED") => Some("finished"),
        Some("ERROR" | "EXPIRED") => Some("failed"),
        Some("CANCELLED") => Some("interrupted"),
        _ => None,
    };

    Fact::new("turn", id, run.started)
        .time("until", run.finished)
        .with("request", run.request.as_deref())
        .with("outcome", outcome)
        .with("error", run.error.as_deref())
}
