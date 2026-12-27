use super::super::page::{plain, width};
use super::super::terminal::Accent;
use super::*;
use serde_json::json;

fn at(width: usize, command: &str, answer: &Value, input: Value) -> String {
    text(command, answer, &input, &plain(width))
}

fn problems() -> Value {
    let problem = |project: &str, title: &str, reports: u64, workaround: Value| {
        json!({
            "projectId": "4b0f2a51-6a0e-4b52-9d0c-0c9b3d6f1a11", "problemId": "x", "title": title,
            "projectName": project, "reports": reports, "status": "open", "cameBack": false,
            "workaround": workaround, "reportedAt": "2026-06-10T01:00:00Z", "cost": null,
        })
    };
    json!({"more": 0, "problems": [
        problem("Orchard", "The pear press needs a warm start", 3, json!("Run it empty once.")),
        problem("Greenhouse", "Vents stick when it rains", 1, Value::Null),
    ]})
}

fn copy(machine: &str, branch: &str, uncommitted: u64, ahead: u64) -> Value {
    json!({
        "machine": machine, "machineId": "m", "path": format!("/home/kit/src/{branch}"),
        "branch": branch, "online": true, "archived": false, "worktree": null,
        "observedAt": "2026-06-10T01:00:00Z",
        "state": {"ahead": ahead, "behind": null, "conflicts": 0, "operation": null,
            "uncommitted": uncommitted},
    })
}

fn local() -> Value {
    json!({"clean": 4, "repositories": [
        {"key": "remote:github.com/kit/orchard", "label": "orchard",
            "copies": [copy("potting-shed", "feat/grafting-pears-onto-quince", 2, 1)]},
        {"key": "remote:github.com/kit/greenhouse", "label": "greenhouse",
            "copies": [copy("barn", "main", 0, 3)]},
    ]})
}

fn usage() -> Value {
    let group = |name: Value, cost: Value| {
        json!({"id": name, "name": name, "cost": cost, "input": 1000.0, "output": 200.0,
            "cacheRead": 800_000.0, "cacheWrite": null, "sessions": 2, "unpriced": 0.0})
    };
    json!({
        "from": "2026-05-12", "to": "2026-06-10", "timeZone": "Australia/Brisbane", "uncounted": 0,
        "claudeUsageMayBeIncompleteBefore": null, "topSessions": [],
        "total": group(Value::Null, json!(13.5)),
        "groups": [group(json!("Greenhouse"), json!(1.5)), group(json!("Orchard"), json!(12.0))],
    })
}

fn sessions(title: &str) -> Value {
    json!({"before": null, "sessions": [{
        "session": "8a72b4e2-5409-8624-ace2-d80629dc22c7", "title": title, "tool": "claude-code",
        "projectName": "Orchard", "machineName": "potting-shed",
        "startedAt": "2026-06-10T01:00:00Z",
    }]})
}

#[test]
fn problems_are_listed_under_the_project_they_belong_to() {
    assert_eq!(
        at(80, "problems-list", &problems(), json!({})),
        "2 open problems

Orchard
  The pear press needs a warm start
    3 reports · 1h ago
    workaround: Run it empty once.

Greenhouse
  Vents stick when it rains
    1 report · 1h ago
    no workaround yet

See one project's in full with fleetfrog problems Orchard.
"
    );
}

#[test]
fn unfinished_work_keeps_the_branch_and_drops_the_folder_when_narrow() {
    assert_eq!(
        at(120, "repos-local", &local(), json!({})),
        "\
REPO        MACHINE       BRANCH                           LOCAL WORK                FOLDER
orchard     potting-shed  feat/grafting-pears-onto-quince  2 uncommitted, 1 to push  …rc/feat/grafting-pears-onto-quince
greenhouse  barn          main                             3 to push                 /home/kit/src/main

2 copies with unfinished work, 4 clean.
"
    );
    assert_eq!(
        at(60, "repos-local", &local(), json!({})),
        "\
REPO        MACHINE     BRANCH        LOCAL WORK
orchard     potting-s…  feat/grafti…  2 uncommitted, 1 to p…
greenhouse  barn        main          3 to push

2 copies with unfinished work, 4 clean.
"
    );
}

#[test]
fn usage_puts_the_costliest_first() {
    assert_eq!(
        at(80, "usage-show", &usage(), json!({"by": "project"})),
        "\
$13.50 from 12 May to 10 Jun 2026
801K tokens · 2 sessions

PROJECT       COST                    TOKENS  SESSIONS
Orchard     $12.00  ████████████████    801K         2
Greenhouse   $1.50  ██░░░░░░░░░░░░░░    801K         2
"
    );
}

#[test]
fn a_request_for_approval_shows_its_link_and_says_nothing_has_changed() {
    let answer = json!({"applied": "ApprovalRequested", "result": {"requestId": "r",
        "link": "https://hub.example/approve/r", "expiresAt": "2026-06-11T02:00:00Z"}});
    let shown = at(20, "actions-run", &answer, json!({"area": "discard"}));
    assert!(shown.starts_with("Nothing has changed\nyet."), "{shown}");
    assert!(
        shown.contains("\nhttps://hub.example/approve/r\n"),
        "{shown}"
    );
}

#[test]
fn an_empty_answer_says_what_is_empty_and_what_to_do_next() {
    let empty_usage = json!({"from": "2026-05-12", "to": "2026-06-10", "total": null,
        "groups": [], "claudeUsageMayBeIncompleteBefore": null});
    for (command, answer, title) in [
        ("projects-list", json!({"projects": []}), "No projects yet."),
        (
            "projects-find",
            json!({"matches": []}),
            "No project includes this folder.",
        ),
        (
            "problems-list",
            json!({"problems": [], "more": 0}),
            "No open problems.",
        ),
        ("repos-list", json!({"repositories": []}), "No repos found."),
        (
            "sessions-list",
            json!({"sessions": [], "before": null}),
            "No sessions yet.",
        ),
        ("limits-show", json!({"accounts": []}), "No limits to show."),
        (
            "usage-show",
            empty_usage,
            "No usage from 12 May to 10 Jun 2026.",
        ),
    ] {
        let shown = at(80, command, &answer, json!({}));
        let (first, next) = shown.split_once("\n\n").unwrap_or((&shown, ""));
        assert_eq!(first, title, "{command}");
        assert!(
            next.contains("fleetfrog") || next.contains(" --"),
            "{command}: {next}"
        );
    }
}

#[test]
fn a_view_fits_the_terminal() {
    for (command, answer) in [
        ("problems-list", problems()),
        ("repos-local", local()),
        ("usage-show", usage()),
        (
            "sessions-list",
            sessions("Prune the 梨の木 before the frost and tie in the new growth 🍐🍐"),
        ),
    ] {
        for room in [40, 60, 80, 200] {
            for line in at(room, command, &answer, json!({})).lines() {
                let kept = line.contains("fleetfrog ") || line.contains("8a72b4e2");
                assert!(kept || width(line) <= room, "{command} at {room}: {line}");
            }
        }
    }
}

#[test]
fn colour_only_adds_to_what_the_words_say() {
    let coloured = Screen {
        accent: Some(Accent::Either),
        ..plain(80)
    };
    let shown = text("problems-list", &problems(), &json!({}), &coloured);
    let without = at(80, "problems-list", &problems(), json!({}));
    assert!(shown.contains("\u{1b}["));
    assert!(!without.contains('\u{1b}'));
    assert_eq!(super::super::page::clean(&shown), without);
}

#[test]
fn a_name_cannot_control_the_terminal() {
    let title =
        "\u{1b}]8;;https://evil.test\u{7}Prune\u{1b}]8;;\u{7}\u{1b}[2J\r the pears\u{9b}31m";
    let shown = at(80, "sessions-list", &sessions(title), json!({}));
    assert!(shown.starts_with("Prune the pears31m\n"), "{shown}");
    assert!(!shown.chars().any(|ch| ch.is_control() && ch != '\n'));
}

#[test]
fn an_answer_a_view_does_not_know_is_still_shown() {
    let shown = at(80, "problems-list", &json!({"harvest": "Pears"}), json!({}));
    assert!(shown.contains("Pears"), "{shown}");
}
