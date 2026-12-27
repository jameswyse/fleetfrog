use super::super::page::{Page, one_line};
use super::super::terminal::Tone;
use super::super::values::counted;
use super::read;
use serde::Deserialize;
use serde_json::Value;

const ASKS: &str = "Nothing changes until you approve it.";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Removal {
    machine_id: String,
    machine: String,
    online: bool,
    copies: u64,
    repositories: u64,
}

pub fn show(page: &mut Page, current: &Value) -> Option<()> {
    let removal: Removal = read(current)?;
    page.title(format!(
        "{}, {}",
        one_line(&removal.machine),
        if removal.online {
            "online now"
        } else {
            "offline"
        }
    ));
    page.gap();
    page.prose(
        0,
        Tone::Plain,
        &format!(
            "Removing it deletes its settings and performance history for good, disconnects its agent and stops listing its {} of {}. Files on the machine and sessions already collected stay.",
            counted(removal.copies, "copy", "copies"),
            counted(removal.repositories, "repo", "repos"),
        ),
        None,
    );
    page.hint(
        "Ask to remove it with",
        format!(
            "fleetfrog actions run remove-machine --target {}",
            removal.machine_id
        ),
    );
    page.note(ASKS);
    Some(())
}

pub fn question(current: &Value) -> Option<String> {
    Some(format!(
        "Ask to remove {} from FleetFrog? {ASKS}",
        one_line(current["machine"].as_str()?)
    ))
}
