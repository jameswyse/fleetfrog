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
            "projectId": format!("id-of-{project}"), "problemId": "x", "title": title,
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

See all statuses for one project with fleetfrog problems list Orchard
"
    );
}

#[test]
fn problem_updates_show_the_writer_and_linked_session_in_order() {
    let mut answer = problems();
    answer["problems"][0]["updates"] = json!([
        {"text": "Check the valve.", "author": null, "createdAt": "2026-06-10T01:00:00Z"},
        {"text": "See kit 42.", "author": "abc", "createdAt": "2026-06-10T02:00:00Z", "source":{"session":"session-7"}}
    ]);
    answer["problems"][0]["updateCount"] = json!(2);
    for input in [json!({}), json!({"project":"Orchard"})] {
        let shown = at(80, "problems-list", &answer, input);
        assert!(shown.contains("Owner"), "{shown}");
        assert!(shown.contains("Client abc"), "{shown}");
        assert!(shown.contains("session-7"), "{shown}");
        assert!(shown.find("Check the valve.").unwrap() < shown.find("See kit 42.").unwrap());
    }
}

#[test]
fn problem_filters_show_closed_status_and_whether_more_updates_exist() {
    let input = json!({"problem": "id"});
    let mut answer = problems();
    answer["problems"][0]["updates"] = json!([
        {"text":"Check #41.", "author":null, "createdAt":"2026-06-10T02:00:00Z"}
    ]);
    answer["problems"][0]["updateCount"] = json!(3);
    answer["problems"][0]["status"] = json!("fixed");
    let shown = at(80, "problems-list", &answer, input.clone());
    assert!(shown.contains("fixed problem"), "{shown}");
    assert!(shown.contains("Latest of 3 updates"), "{shown}");
    let empty = json!({"problems":[],"more":0});
    assert_eq!(
        at(80, "problems-list", &empty, input),
        "No matching problems.\n"
    );
}

#[test]
fn filtered_problems_name_the_status_and_keep_empty_searches_distinct() {
    let mut fixed = problems();
    for item in fixed["problems"].as_array_mut().unwrap() {
        item["status"] = json!("fixed");
    }
    assert!(
        at(80, "problems-list", &fixed, json!({"status":"fixed"})).starts_with("2 fixed problems")
    );
    assert_eq!(
        at(
            80,
            "problems-list",
            &json!({"problems":[],"more":0}),
            json!({"search":"seed"})
        ),
        "No matching problems.\n"
    );
}

#[test]
fn problems_show_descriptions_before_workarounds() {
    let mut answer = problems();
    answer["problems"][0]["description"] = json!("Oil is cold.\nThe pump stalls.");
    answer["problems"][0]["merged"] = json!([{
        "title": "Press stalls in the cold",
        "description": "The pump loses pressure.",
        "workaround": "Warm the oil first.",
        "status": "open",
    }]);
    answer["problems"][1]["description"] = Value::Null;
    let brief = at(80, "problems-list", &answer, json!({}));
    assert!(
        brief.contains(
            "description: Oil is cold. The pump stalls.\n    workaround: Run it empty once."
        ),
        "{brief}"
    );
    let full = at(80, "problems-list", &answer, json!({"project": "Orchard"}));
    assert!(
        full.contains(
            "Description: Oil is cold.\n    The pump stalls.\n    Workaround: Run it empty once."
        ),
        "{full}"
    );
    for view in [brief, full] {
        assert!(
            view.contains(
                "Description: The pump loses pressure.\n      Workaround: Warm the oil first."
            ),
            "{view}"
        );
    }
}

#[test]
fn a_brief_problem_description_keeps_to_two_lines() {
    let mut answer = problems();
    answer["problems"][0]["description"] = json!(
        "The press only starts once the oil is warm, and the valve sticks whenever the room is cold.\nTurn the valve twice before pressing, then wait for the gauge to settle."
    );
    let shown = at(50, "problems-list", &answer, json!({}));
    let description: Vec<&str> = shown
        .lines()
        .skip_while(|line| !line.contains("description: "))
        .take(2)
        .collect();
    assert_eq!(description.len(), 2, "{shown}");
    assert!(description[1].ends_with('…'), "{shown}");
    assert!(
        shown.contains("\n    workaround: Run it empty once.\n"),
        "{shown}"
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
    let mut answer = usage();
    answer["total"]["cacheHitRate"] = json!(0.75);
    answer["groups"][1]["cacheHitRate"] = json!(0.75);
    assert_eq!(
        at(80, "usage-show", &answer, json!({"by": "project"})),
        "\
$13.50 from 12 May to 10 Jun 2026
801K tokens · 2 sessions · 75% cache hit rate

PROJECT       COST  TOKENS  CACHE HIT RATE  SESSIONS
Orchard     $12.00    801K             75%         2  ████████████████
Greenhouse   $1.50    801K               -         2  ██░░░░░░░░░░░░░░
"
    );
}

#[test]
fn usage_keeps_partial_prices_visible_at_eighty_columns() {
    let mut answer = usage();
    answer["groups"][0]["unpriced"] = json!(1);
    answer["groups"][0]["cacheHitRate"] = json!(0.5);
    let shown = at(80, "usage-show", &answer, json!({"by": "project"}));
    assert!(shown.contains("some without a price"), "{shown}");
    assert!(shown.contains("50%"), "{shown}");
}

#[test]
fn usage_names_token_types_and_shows_the_fast_premium() {
    let mut answer = usage();
    let groups = &mut answer["groups"];
    groups[0]["name"] = Value::Null;
    groups[1]["name"] = Value::Null;
    groups[0]["id"] = json!("cacheRead");
    groups[1]["id"] = json!("cacheWrite");
    let types = at(80, "usage-show", &answer, json!({"by": "type"}));
    assert!(!types.contains("CACHE HIT RATE"), "{types}");
    assert!(
        types.contains("TYPE") && types.contains("Cache read") && types.contains("Cache write"),
        "{types}"
    );

    answer["groups"][0]["id"] = json!("standard");
    answer["groups"][1]["id"] = json!("fast");
    answer["groups"][1]["extraForFast"] = json!(6);
    let speeds = at(80, "usage-show", &answer, json!({"by":"speed"}));
    assert!(
        speeds.contains("SPEED") && speeds.contains("Standard"),
        "{speeds}"
    );
    assert!(
        speeds.contains("Fast includes $6.00 extra over the standard rate."),
        "{speeds}"
    );
}

#[test]
fn usage_balances_cents_and_reports_partial_fast_prices() {
    let mut answer = usage();
    answer["total"]["cost"] = json!(0.028);
    for (index, speed) in ["standard", "fast"].iter().enumerate() {
        answer["groups"][index]["name"] = Value::Null;
        answer["groups"][index]["id"] = json!(speed);
        answer["groups"][index]["cost"] = json!(0.014);
    }
    answer["groups"][1]["extraForFast"] = json!(0.007);
    answer["groups"][1]["unpriced"] = json!(100);
    let shown = at(80, "usage-show", &answer, json!({"by": "speed"}));
    assert!(
        shown.starts_with("$0.03") && shown.contains("$0.02") && shown.contains(" $0.01 "),
        "{shown}"
    );
    assert!(
        shown.contains("Priced Fast responses include <$0.01 extra"),
        "{shown}"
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
fn activity_order_shows_when_the_session_was_last_active() {
    let mut answer = sessions("Check the pond filter");
    answer["sessions"][0]["activeAt"] = json!("2026-06-10T01:45:00Z");
    let active = at(80, "sessions-list", &answer, json!({"order": "active"}));
    assert!(active.contains("15m ago"), "{active}");
    let started = at(80, "sessions-list", &answer, json!({}));
    assert!(started.contains("1h ago"), "{started}");
}

#[test]
fn a_session_says_whether_the_rest_is_still_arriving_or_never_will() {
    let mut answer = sessions("Check the pond filter");
    answer["sessions"][0]["incomplete"] = json!(true);
    let arriving = at(120, "sessions-list", &answer, json!({}));
    assert!(arriving.contains("incomplete"), "{arriving}");

    answer["sessions"][0]["endedShort"] = json!(true);
    let ended = at(120, "sessions-list", &answer, json!({}));
    assert!(
        ended.contains("ended short") && !ended.contains("incomplete"),
        "{ended}"
    );
}

#[test]
fn search_shows_group_names_and_the_last_successful_command() {
    let mut answer = sessions("Check the pond filter");
    answer["counts"] = json!([{
        "projectName": "Orchard", "machineName": "Studio", "sessions": 2, "tool": "codex"
    }]);
    answer["lastCommand"] =
        json!({"summary": "pnpm test filter", "link": "https://hub.test/sessions/one?at=2"});
    let shown = at(80, "sessions-list", &answer, json!({"text": "pond filter"}));
    for text in [
        "2 sessions",
        "Orchard",
        "Studio",
        "Last successful command (preview)",
        "See the full command at",
        "pnpm test filter",
        "https://hub.test/sessions/one?at=2",
    ] {
        assert!(shown.contains(text), "{shown}");
    }
}

#[test]
fn a_refresh_request_points_to_the_latest_readings() {
    let shown = at(80, "limits-refresh", &json!({"requested": true}), json!({}));
    assert!(shown.contains("refresh requested"), "{shown}");
    assert!(shown.contains("fleetfrog limits"), "{shown}");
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
    assert!(shown.starts_with("Prune the pears\n"), "{shown}");
    assert!(!shown.chars().any(|ch| ch.is_control() && ch != '\n'));
}

#[test]
fn an_answer_a_view_does_not_know_is_still_shown() {
    let shown = at(80, "problems-list", &json!({"harvest": "Pears"}), json!({}));
    assert!(shown.contains("Pears"), "{shown}");
}

#[test]
fn projects_that_share_a_name_keep_their_own_problems() {
    let mut answer = problems();
    answer["problems"][1]["projectName"] = json!("Orchard");
    let shown = at(80, "problems-list", &answer, json!({}));
    assert!(shown.contains("\nOrchard\n  id-of-Orchard\n"), "{shown}");
    assert!(shown.contains("\nOrchard\n  id-of-Greenhouse\n"), "{shown}");
    assert!(
        shown.ends_with("fleetfrog problems list id-of-Orchard\n"),
        "{shown}"
    );
}

#[test]
fn a_search_for_separate_words_keeps_the_matching_word_on_screen() {
    let answer = json!({"hits": [{
        "session": "s", "ordinal": 1, "tool": "codex", "kind": "assistant",
        "snippet": format!("{}PUMP by the pond", "start ".repeat(13)), "word": "pump"
    }]});
    let shown = at(60, "sessions-search", &answer, json!({"text": "pump pond"}));
    assert!(shown.contains("PUMP by the pond"), "{shown}");
}

#[test]
fn only_a_finished_text_search_suggests_other_phrases() {
    for (command, list) in [("sessions-search", "hits"), ("sessions-list", "sessions")] {
        let answer = json!({list: []});
        let shown = at(80, command, &answer, json!({"text": "pears"}));
        assert!(shown.contains("Try two more short phrases"), "{shown}");
    }
    let shown = at(
        80,
        "sessions-list",
        &json!({"sessions":[]}),
        json!({"agent":"codex"}),
    );
    assert!(shown.contains("Try fewer filters"), "{shown}");
}

#[test]
fn a_finished_text_search_suggests_removing_filters_only_when_they_could_hide_matches() {
    for (command, list) in [("sessions-search", "hits"), ("sessions-list", "sessions")] {
        let answer = json!({list: []});
        for input in [
            json!({"text": "pears", "project": "orchard"}),
            json!({"text": "pears", "from": "2026-09-01"}),
        ] {
            let shown = at(80, command, &answer, input);
            assert!(shown.contains("Try removing filters"), "{shown}");
            assert!(shown.contains("Try two more short phrases"), "{shown}");
        }
        let shown = at(80, command, &answer, json!({"text": "pears", "limit": 10}));
        assert!(!shown.contains("removing filters"), "{shown}");
    }
}

#[test]
fn a_search_that_paused_does_not_say_nothing_matches() {
    for (command, list) in [("sessions-search", "hits"), ("sessions-list", "sessions")] {
        let answer = json!({list: [], "before": "1/a"});
        let shown = at(
            80,
            command,
            &answer,
            json!({"text": "pears", "project": "orchard"}),
        );
        assert!(!shown.contains("removing filters"), "{shown}");
        assert!(shown.starts_with("Nothing found so far."), "{shown}");
        assert!(!shown.contains("Try two more"), "{shown}");
        assert!(shown.ends_with("with --before 1/a\n"), "{shown}");
    }
}

#[test]
fn machine_history_skips_missing_gpu_readings_and_counts_zero() {
    let input = json!({"area": "hour", "target": "m"});
    let readings = |rows: Value| {
        at(
            80,
            "actions-list",
            &json!({"current": {"readings": rows}}),
            input.clone(),
        )
    };
    let older = json!({"at": "2026-06-10T01:00:00Z", "cpu": 0.25});
    let missing = json!({"at": "2026-06-10T01:01:00Z", "gpu": null});
    let shown = readings(json!([older, missing]));
    assert!(shown.contains("CPU"), "{shown}");
    assert!(!shown.contains("GPU"), "{shown}");
    let shown = readings(json!([
        older, missing,
        {"at": "2026-06-10T01:02:00Z", "gpu": 0},
        {"at": "2026-06-10T01:03:00Z", "gpu": 0.5}
    ]));
    let row = shown.lines().find(|line| line.contains("GPU")).unwrap();
    assert_eq!(
        row.split_whitespace().collect::<Vec<_>>(),
        ["GPU", "50%", "0%", "25%", "50%"]
    );
}

#[test]
fn prompt_readings_distinguish_a_single_sample_from_a_peak() {
    let shown = at(
        80,
        "sessions-timeline",
        &json!({"prompt":{"runs":[],"steps":[],"machineUsage":{
          "cpu":{"average":0.5,"peak":0.75,"readings":2},
          "memory":{"average":0.25,"peak":0.25,"readings":1}
        }}}),
        json!({"session": "s", "prompt": 1}),
    );
    assert!(
        shown.contains("Machine CPU 50% average, 75% peak"),
        "{shown}"
    );
    assert!(shown.contains("Machine memory 25%"), "{shown}");
    assert!(!shown.contains("25% peak"), "{shown}");
    assert!(!shown.contains("GPU"), "{shown}");
}

#[test]
fn a_prompt_can_have_only_gpu_readings() {
    let shown = at(
        80,
        "sessions-timeline",
        &json!({"prompt":{"runs":[],"steps":[],"machineUsage":{
          "gpu":{"average":0.25,"peak":0.5,"readings":2}
        }}}),
        json!({"session": "s", "prompt": 1}),
    );
    assert!(
        shown.contains("Machine GPU 25% average, 50% peak"),
        "{shown}"
    );
}

#[test]
fn more_of_a_timeline_keeps_its_order() {
    let prompt = json!({"ordinal": 4, "text": "Prune", "startedAt": null, "durationMs": null,
        "cost": null, "startedCount": 0});
    let shown = at(
        80,
        "sessions-timeline",
        &json!({"prompts": [prompt], "after": 4}),
        json!({"session": "s", "order": "duration"}),
    );
    assert!(
        shown.ends_with("timeline s --order duration --after 4\n"),
        "{shown}"
    );
}

#[test]
fn usage_without_a_price_is_not_free() {
    let mut answer = usage();
    answer["groups"][0]["cost"] = Value::Null;
    answer["series"] =
        json!([{"id": "Greenhouse", "start": "2026-06-01", "cost": null, "tokens": 9.0}]);
    let shown = at(80, "usage-show", &answer, json!({"by": "project"}));
    assert_eq!(shown.matches("no price").count(), 2, "{shown}");
    assert!(!shown.contains("$0.00"), "{shown}");
}

#[test]
fn work_that_could_not_be_counted_is_not_none() {
    let mut answer = local();
    answer["repositories"][1]["copies"][0]["state"]["ahead"] = Value::Null;
    let shown = at(100, "repos-local", &answer, json!({}));
    assert!(shown.contains("unpushed work unknown"), "{shown}");

    let mut answer = local();
    answer["repositories"][1]["copies"][0]["state"]["ahead"] = json!(0);
    let linked = at(100, "repos-local", &answer, json!({}));
    assert!(!linked.contains("unknown"), "{linked}");
    answer["repositories"][1]["copies"][0]["state"]["unpushedBranches"] = Value::Null;
    let shown = at(100, "repos-local", &answer, json!({}));
    assert!(shown.contains("unpushed work unknown"), "{shown}");
}

#[test]
fn repo_details_and_local_work_name_unpushed_branches() {
    let mut answer = local();
    answer["repositories"][0]["copies"][0]["branch"] = json!("main");
    answer["repositories"][0]["copies"][0]["state"]["unpushedBranches"] = json!(2);
    answer["repositories"][0]["copies"][0]["state"]["unpushedBranchNames"] =
        json!(["main", "grafting"]);
    for command in ["repos-show", "repos-local"] {
        let shown = at(80, command, &answer, json!({}));
        assert!(shown.contains("1 unpushed: grafting"), "{shown}");
        assert!(!shown.contains("unpushed: main"), "{shown}");
    }
}

#[test]
fn a_waiting_request_says_what_it_would_do_at_any_width() {
    let answer = json!({"current": [{"requestId": "r", "action": "Discard",
        "name": "greenhouse-climate-controller", "machine": "potting-shed", "state": "Waiting",
        "requestedAt": "2026-06-10T01:00:00Z", "link": "https://hub.example/approve/r"}]});
    let shown = at(40, "actions-list", &answer, json!({"area": "requests"}));
    assert_eq!(
        shown,
        "\
Discard changes in
greenhouse-climate-controller on
potting-shed
  Waiting for you. Nothing has changed
  yet.
  asked 1h ago · r
  https://hub.example/approve/r
"
    );
}

#[test]
fn machine_totals_show_partial_coverage_and_the_machine_setting() {
    let answer = json!({
        "machines": [{"label": "shed", "connection": {"_tag": "Offline"}, "includeInFleetStats": false}],
        "fleetStats": {
            "machines": 2,
            "cpuCores": {"machines": 2, "total": 16},
            "memoryBytes": {"machines": 1, "total": 17179869184_u64},
            "diskBytes": {"machines": 0, "total": null}
        }
    });
    let list = at(100, "machines-list", &answer, json!({}));
    assert!(
        list.contains("2 machines · 16 CPU cores · 16 GB (1/2) memory · – disk"),
        "{list}"
    );
    let detail = at(80, "machines-show", &answer, json!({}));
    assert!(detail.contains("Excluded"), "{detail}");
}

#[test]
fn machine_usage_percentages_fit_the_list_and_detail_at_eighty_columns() {
    let answer = json!({"machines": [{
        "label": "potting-shed", "connection": {"_tag": "Online"},
        "system": {"memoryBytes": 16_000_000_000.0},
        "usage": {"runningCodingAgents": 3, "memoryUsedBytes": 8_000_000_000.0, "memoryUsedPercent": 50, "disks": [
            {"name": "/", "holdsHome": true, "totalBytes": 100_000_000_000.0,
                "freeBytes": 1_000_000_000.0, "usedPercent": 99}
        ]}
    }]});
    for command in ["machines-list", "machines-show"] {
        let shown = at(80, command, &answer, json!({}));
        assert!(!shown.contains("Coding agent processes"), "{shown}");
        assert!(shown.contains("50%"), "{shown}");
        assert!(shown.contains("99% used"), "{shown}");
        assert!(shown.contains("nearly full"), "{shown}");
    }
}

#[test]
fn a_file_search_opens_the_matched_version_and_path() {
    let answer = json!({"items": [{
        "item": "i", "title": "Notes", "version": 3, "kind": "document", "size": 9,
        "match": {"version": 1, "path": "-pear recipes.md", "line": null}
    }], "before": null});
    let shown = at(80, "library-search", &answer, json!({"sha256": "checksum"}));

    assert!(shown.contains("version 1 · -pear recipes.md"), "{shown}");
    assert!(
        shown.contains("library show i --version 1 --path='-pear recipes.md'"),
        "{shown}"
    );
    let text_search = at(80, "library-search", &answer, json!({"text": "pear"}));
    assert!(text_search.contains("Open one with fleetfrog library show Notes"));
}

#[test]
fn a_library_file_search_inside_a_folder_shows_the_matching_version_and_path() {
    let answer = json!({"items": [{
        "id": "site", "name": "Tour", "version": 2,
        "match": {"version": 1, "path": "pages/index.html", "line": null}
    }], "next": null});
    let shown = at(
        80,
        "library-search",
        &answer,
        json!({"in": "garden", "sha256": "checksum"}),
    );
    assert!(shown.contains("version 1 · pages/index.html"), "{shown}");
}

#[test]
fn an_empty_machine_scope_points_to_the_machine_with_unfinished_work() {
    let answer = json!({"repositories": [], "clean": 0, "unfinishedElsewhere": ["potting-shed"]});
    for command in ["repos-list", "repos-show", "repos-local"] {
        let shown = at(
            80,
            command,
            &answer,
            json!({"machine": "studio", "repo": "orchard"}),
        );
        assert!(
            shown.contains("FleetFrog last saw unfinished work on potting-shed."),
            "{shown}"
        );
        if command == "repos-local" {
            assert!(
                shown.contains("No copies of this repo on that machine."),
                "{shown}"
            );
        }
    }
}

#[test]
fn reading_on_in_an_older_file_stays_in_that_file_and_version() {
    let answer = json!({"item": "i", "version": 1, "latestVersion": 3, "link": "https://hub.example/i",
        "file": {"path": "notes/pears.md", "size": 9}, "content": {"text": "Pears", "next": 5}});
    let shown = at(
        80,
        "library-show",
        &answer,
        json!({"item": "Notes", "version": 1}),
    );
    assert!(shown.starts_with("notes/pears.md\n"), "{shown}");
    assert!(
        shown.contains("library show Notes --version 1 --path notes/pears.md --offset 5\n"),
        "{shown}"
    );
}

#[test]
fn a_changed_list_shows_what_it_holds_before_it_is_saved() {
    let link = |address: &str| json!({"links": [{"name": "Dashboard", "address": address}]});
    let shown = settings::review(
        &plain(60),
        "machines",
        &json!({"current": link("https://old.example")}),
        &link("https://new.example"),
        &json!({}),
    );
    for address in ["https://old.example", "https://new.example"] {
        assert!(shown.contains(address), "{shown}");
    }
}

#[test]
fn a_clone_is_reviewed_by_machine_name_and_whole_folder() {
    let change = json!({"clones": [{"repositoryKey": "remote:github.com/kit/orchard",
        "machineId": "m1", "destination": "/home/kit/work/a-long-folder-name/orchard"}]});
    let shown = settings::review(
        &plain(40),
        "clone",
        &json!({}),
        &change,
        &json!({"machineNames": {"m1": "barn"}}),
    );
    assert_eq!(
        shown,
        "\
kit/orchard to
/home/kit/work/a-long-folder-name/orchar
d on barn

Clone this?
"
    );
}

#[test]
fn a_session_keeps_its_details_beside_its_id_when_narrow() {
    let shown = at(40, "sessions-list", &sessions("Prune the pears"), json!({}));
    assert!(
        shown.starts_with(
            "Prune the pears\n  1h ago · Orchard · Claude\n  8a72b4e2-5409-8624-ace2-d80629dc22c7\n"
        ),
        "{shown}"
    );
}

#[test]
fn an_inspection_names_only_what_would_be_lost() {
    let current = json!({"machineId": "m", "name": "barn", "path": "/home/kit/orchard",
        "state": "Checked", "nothingUnique": false, "sizeBytes": 895_000_000,
        "remote": {"_tag": "Unreachable", "message": "Could not resolve host"},
        "unpushedBranches": 1, "unpushedCommits": 2, "unpushedTags": 0, "operation": "rebase",
        "submodules": 0, "stashes": 0, "changedFiles": 0, "untrackedFiles": 3, "ignored": 1,
        "caches": {"total": 1, "bytes": 555_000_000}, "linkedWorktrees": 0, "brokenWorktrees": 0,
        "deletionProblem": null});
    assert_eq!(
        at(
            80,
            "actions-run",
            &json!({"inspectionId": "i", "current": current}),
            json!({"area": "inspect"})
        ),
        "\
/home/kit/orchard on barn
895 MB

Only in this copy
  2 unpushed commits
  1 unpushed branch
  3 untracked files
  1 ignored file
  rebase in progress

Couldn't reach the remote, so this can be out of date: Could not resolve host

Also here
  1 folder that tools rebuild, 555 MB

See the names and sizes with fleetfrog actions inspection-files --target i
Move this copy to the Trash with fleetfrog actions trash --target i
Or see what deleting it for good loses with
  fleetfrog actions delete-copy --target i
"
    );
}

#[test]
fn a_file_name_with_a_new_line_stays_on_its_own_row() {
    let answer = json!({"current": {"name": "barn", "path": "/orchard", "state": "Checked",
        "ignored": {"items": [{"path": "pear\nand 9 more", "sizeBytes": 10}], "total": 1},
        "caches": []}});
    let shown = at(
        80,
        "actions-list",
        &answer,
        json!({"area": "inspection-files", "target": "i"}),
    );
    assert!(shown.contains("  pear and 9 more  10 B\n"), "{shown}");
    let unknown = at(80, "actions-list", &json!({"file": "pear\nand"}), json!({}));
    assert!(unknown.contains("pear and"), "{unknown}");
}

#[test]
fn disk_use_shows_what_fills_the_disk() {
    let mut answer = json!({"current": {"name": "barn", "blocked": null,
        "measurement": {"state": "Idle"}, "latest": {
            "measuredAt": "2026-06-10T01:00:00Z",
            "disk": {"name": "/", "totalBytes": 1e12, "usedBytes": 4e11,
                "nearlyFull": true},
            "groups": [{"kind": "containers", "bytes": 2e11, "incomplete": true, "parts": []}],
            "everythingElseBytes": 2e11, "copies": {"total": 0, "bytes": 0},
            "otherLargeItems": [
                {"path": "/orchard/old/target", "kind": "rebuildable", "bytes": 3e10},
                {"path": "/orchard/seeds.img", "kind": "folder", "bytes": 2e9, "incomplete": true}],
            "localSnapshots": 3,
            "unchangedForAMonth": {"total": 0, "bytes": 0}, "largestCopies": []}}});
    assert_eq!(
        at(
            60,
            "actions-list",
            &answer,
            json!({"area": "disk-use", "target": "barn"})
        ),
        "\
barn
400 GB used of 1.0 TB on / · measured 1h ago

Containers  over 200 GB  ████████░░░░░░░░

Other large files and folders
       SIZE  PATH
      30 GB  /orchard/old/target  Can be rebuilt
over 2.0 GB  /orchard/seeds.img

3 Time Machine snapshots. Deleted files stay on the disk
until their snapshots go. To delete snapshots, open Disk
Utility and choose View › Show APFS Snapshots.

Measure it again with
  fleetfrog actions run disk-use --target barn change=Start
Use change=Copies to measure just the repos.
"
    );

    answer["current"]["latest"]["disk"]["nearlyFull"] = json!(false);
    let roomy = at(
        60,
        "actions-list",
        &answer,
        json!({"area": "disk-use", "target": "barn"}),
    );
    assert!(!roomy.contains("snapshots"), "{roomy}");
}

#[test]
fn an_agent_that_cannot_update_says_why() {
    let agent = |name: &str, blocked: Value| {
        json!({"machineId": name, "name": name, "agentVersion": "1.1.0",
            "update": {"state": "OutOfDate"}, "runsInProgress": 0, "blocked": blocked})
    };
    let current = json!({"hubVersion": "1.2.0", "machines": [
        agent("barn", Value::Null), agent("shed", json!("It's offline. Reconnect it first."))]});
    let shown = settings::review(
        &plain(80),
        "update-agent",
        &json!({"current": current}),
        &json!({"target": "all"}),
        &json!({}),
    );
    assert_eq!(
        shown,
        "\
MACHINE  AGENT  STATUS
barn     1.1.0  ready to update
shed     1.1.0  can't update now

shed: It's offline. Reconnect it first.

Update 1 agent to 1.2.0? Each one restarts.
"
    );
}

fn checked(more: Value) -> Value {
    let mut current = json!({"machineId": "m", "name": "barn", "path": "/orchard",
        "state": "Checked", "nothingUnique": true, "sizeBytes": 1000,
        "remote": {"_tag": "Fetched"}, "changedFiles": 0, "untrackedFiles": 0, "ignored": 0,
        "caches": {"total": 0, "bytes": 0}});
    for (key, value) in more.as_object().unwrap() {
        current[key] = value.clone();
    }
    json!({"inspectionId": "i", "current": current})
}

#[test]
fn an_inspection_only_vouches_for_what_it_checked() {
    let shown = |more| {
        at(
            80,
            "actions-run",
            &checked(more),
            json!({"area": "inspect"}),
        )
    };
    assert_eq!(
        shown(json!({})),
        "/orchard on barn\n1.0 KB\n\nEverything here is also on the remote.\n\nMove this copy to the Trash with fleetfrog actions trash --target i\nOr see what deleting it for good loses with\n  fleetfrog actions delete-copy --target i\n"
    );
    let linked = shown(json!({"linkedWorktrees": 2}));
    assert!(!linked.contains("Everything"), "{linked}");
    assert!(
        linked.contains("2 linked worktrees, which this didn't check"),
        "{linked}"
    );
    let missing = shown(json!({"nothingUnique": false, "missing": {"_tag": "Gone"}}));
    assert!(missing.contains("The folder is missing."), "{missing}");
    assert!(!missing.contains("Found no work"), "{missing}");
}

#[test]
fn names_left_out_say_whether_json_has_them() {
    let items: Vec<Value> = (0..100)
        .map(|at| json!({"path": format!("pear-{at}"), "sizeBytes": 10}))
        .collect();
    let answer = json!({"current": {"name": "barn", "path": "/orchard", "state": "Checked",
        "ignored": {"items": items, "total": 150}, "caches": []}});
    let shown = at(
        80,
        "actions-list",
        &answer,
        json!({"area": "inspection-files", "target": "i"}),
    );
    assert!(
        shown.ends_with("  and 80 more, which --json lists\n  and 50 the machine didn't name\n"),
        "{shown}"
    );
}

#[test]
fn an_empty_update_list_does_not_claim_every_agent_is_current() {
    let shown = at(
        80,
        "actions-list",
        &json!({"current": {"hubVersion": "1.2.0", "machines": [], "otherMachines": 1}}),
        json!({"area": "update-agent", "target": "all"}),
    );
    assert_eq!(shown, "No agents to update. The hub is on 1.2.0.\n");
}

#[test]
fn a_rescan_is_offered_only_when_the_agent_reports_repos() {
    let shown = |blocked: Value| {
        let mut current = json!({"name": "barn", "online": true,
            "lastDiscoveryAt": null, "lastStatusAt": null});
        if !blocked.is_null() {
            current["blocked"] = blocked;
        }
        at(
            80,
            "actions-list",
            &json!({"current": current}),
            json!({"area": "rescan", "target": "barn"}),
        )
    };
    let unsupported = shown(json!("The agent on this machine doesn't report repos."));
    assert!(
        unsupported.contains("The agent on this machine doesn't report repos."),
        "{unsupported}"
    );
    assert!(!unsupported.contains("actions run rescan"), "{unsupported}");
    let from_an_older_hub = shown(Value::Null);
    assert!(
        from_an_older_hub.contains("actions run rescan --target barn"),
        "{from_an_older_hub}"
    );
}

#[test]
fn an_agent_whose_update_failed_is_tried_again_by_name() {
    let answer = json!({"current": {"hubVersion": "1.2.0", "machines": [{"machineId": "m",
        "name": "barn", "agentVersion": "1.1.0", "blocked": null,
        "update": {"state": "Failed", "message": "The disk is full."}}]}});
    let shown = at(
        80,
        "actions-list",
        &answer,
        json!({"area": "update-agent", "target": "all"}),
    );
    assert!(
        shown.ends_with("Try barn again with fleetfrog actions run update-agent --target m\n"),
        "{shown}"
    );
}

#[test]
fn private_space_is_shown_only_when_the_measurement_identifies_shared_files() {
    let mut answer = json!({"current":{"copies":[{
        "repositoryKey":"remote:example.test/kit/plum","path":"/work/plum","bytes":8000000,
        "rebuildableBytes":4000000,"changedAt":null
    }]}});
    let show = |value: &Value| {
        at(
            110,
            "actions-list",
            value,
            json!({"area":"disk-use-copies","target":"barn"}),
        )
    };
    assert!(!show(&answer).contains("PRIVATE"));
    answer["current"]["copies"][0]["privateBytes"] = json!(8000000);
    assert!(!show(&answer).contains("PRIVATE"));
    answer["current"]["copies"][0]["privateBytes"] = json!(3000000);
    answer["current"]["copies"][0]["privateRebuildableBytes"] = json!(0);
    let shared = show(&answer);
    assert!(
        shared.contains("PRIVATE")
            && shared.contains("3.0 MB")
            && shared.contains("4.0 MB (0 B private)"),
        "{shared}"
    );
}

#[test]
fn measuring_only_copies_shows_the_result_without_suggesting_a_full_scan_started() {
    let shown = at(
        100,
        "actions-list",
        &json!({"current":{"incomplete":true,"copies":[{
            "repositoryKey":"remote:example.test/kit/plum","path":"/work/plum","bytes":8000000,
            "rebuildableBytes":4000000,"changedAt":null
        }]}}),
        json!({"area": "disk-use-copies", "target": "barn"}),
    );
    assert!(
        shown.contains("plum") && shown.contains("8.0 MB") && shown.contains("incomplete"),
        "{shown}"
    );
    assert!(!shown.contains("Started measuring"), "{shown}");
    let started = at(
        100,
        "actions-run",
        &json!({"applied":"MeasureDiskUse","result":{"state":"MeasuringCopies"}}),
        json!({"area":"disk-use","target":"barn"}),
    );
    assert!(
        started.contains("fleetfrog actions disk-use-copies --target barn"),
        "{started}"
    );
}

#[test]
fn a_measurement_that_fails_at_once_does_not_say_it_started() {
    let answer = json!({"applied": "MeasureDiskUse",
        "result": {"state": "Failed", "message": "The machine disconnected."}});
    assert_eq!(
        at(
            80,
            "actions-run",
            &answer,
            json!({"area": "disk-use", "target": "barn"})
        ),
        "The measurement failed.\nThe machine disconnected.\n"
    );
}

#[test]
fn an_offline_machine_explains_why_no_build_folders_are_available() {
    let shown = at(
        80,
        "actions-list",
        &json!({"current":{"machineId":"abc","blocked":"Barn is offline.","copies":[]}}),
        json!({"area":"clear-build-files","target":"abc"}),
    );
    assert!(shown.contains("Barn is offline."), "{shown}");
    assert!(!shown.contains("Measure"), "{shown}");
}

#[test]
fn clearing_build_files_names_the_folders_before_confirmation() {
    let answer = json!({"current":{"machineId":"abc","copies":[{"path":"/repos/orchard","bytes":4000,"folders":["node_modules","api/target"],"blocked":null},{"path":"/repos/other","bytes":37,"folders":["dist"],"blocked":null}]}});
    let shown = at(
        80,
        "actions-list",
        &answer,
        json!({"area":"clear-build-files","target":"abc"}),
    );
    assert!(
        shown.contains("run clear-build-files --target abc"),
        "{shown}"
    );
    let question = settings::review(
        &plain(100),
        "clear-build-files",
        &answer,
        &json!({"machineId":"abc","paths":["/repos/orchard"]}),
        &Value::Null,
    );
    for text in [
        "node_modules",
        "api/target",
        "The code stays",
        "Ask to clear",
    ] {
        assert!(question.contains(text), "{question}");
    }
    assert!(!question.contains("/repos/other"));
}

#[test]
fn clone_lists_the_github_target_even_without_repos() {
    for repos in [json!([]), json!([{"label":"orchard"}])] {
        let shown = at(
            80,
            "actions-list",
            &json!({"current": repos}),
            json!({"area": "clone"}),
        );
        assert!(shown.contains("--target github:owner/repo"), "{shown}");
    }
}

#[test]
fn a_repo_that_cannot_be_cloned_says_why_and_suggests_nothing() {
    let answer = |blocked: Value| {
        json!({"current": {
            "repositories": [{"repositoryKey": "remote:example.test/orchard", "name": "orchard", "blocked": blocked}],
            "machines": [{"machineId": "m", "name": "barn", "blocked": null, "roots": [
                {"path": "/gone", "status": "Missing"}, {"path": "/work", "status": "Folder"}]}]}})
    };
    let input = json!({"area": "clone", "target": "orchard"});
    let blocked = at(
        80,
        "actions-list",
        &answer(json!("Rescan first.")),
        input.clone(),
    );
    assert!(
        blocked.contains("Can't clone orchard. Rescan first."),
        "{blocked}"
    );
    assert!(!blocked.contains("actions run clone"), "{blocked}");
    let ready = at(80, "actions-list", &answer(Value::Null), input);
    assert!(ready.contains("/work/<new folder>"), "{ready}");
}

#[test]
fn a_library_file_that_is_not_text_can_still_be_opened() {
    let file = |more: Value| {
        let mut answer = json!({"item": "i", "version": 1, "latestVersion": 1,
            "link": "https://hub.example/i", "file": {"path": "pear.pdf", "size": 9}, "content": null});
        for (key, value) in more.as_object().unwrap() {
            answer[key] = value.clone();
        }
        at(
            80,
            "library-show",
            &answer,
            json!({"item": "Notes", "path": "pear.pdf"}),
        )
    };
    let shown = file(
        json!({"address": "https://hub.example/d/pear.pdf", "expiresAt": "2026-06-10T03:00:00Z"}),
    );
    assert!(
        shown.contains("\nhttps://hub.example/d/pear.pdf\n"),
        "{shown}"
    );
    assert!(!shown.contains("Files"), "{shown}");
    let shown = file(json!({"reason": "LibraryFileMissing"}));
    assert!(shown.contains("The file is missing"), "{shown}");
}

#[test]
fn a_folder_the_agent_cannot_create_says_what_to_do() {
    let answer = json!({"applied": "ChangeFolder",
        "help": "If it doesn't exist, create it on the machine."});
    let shown = at(
        80,
        "actions-run",
        &answer,
        json!({"area": "folders", "target": "barn"}),
    );
    assert!(
        shown.starts_with("Saved.\n\nIf it doesn't exist, create it on the machine.\n"),
        "{shown}"
    );
}

fn stored(repo: &str, blocked: Value) -> Value {
    json!({
        "machineId": "m-1", "machine": "potting-shed", "path": format!("/home/kit/src/{repo}"),
        "repositoryKey": format!("remote:github.com/kit/{repo}"),
        "movesTo": blocked.is_null().then(|| format!("/home/kit/archive/{repo}")),
        "worktrees": [{"from": "/home/kit/src/pears", "to": "/home/kit/archive/pears"}],
        "blocked": blocked,
        "localWork": {
            "head": {"_tag": "Branch", "name": "main", "upstream": null},
            "changedFiles": 2, "untrackedFiles": 0,
            "stashes": {"total": 2, "messages": ["On main: grafts\nand cuttings"]},
            "unpushedBranches": [{"name": "feat/quince", "commits": 3}],
        },
    })
}

#[test]
fn archiving_shows_what_moves_where_and_how_to_put_it_back() {
    let answer = json!({"current": [stored("orchard", Value::Null)]});
    let input = json!({"area": "archive", "target": "orchard"});
    assert_eq!(
        at(100, "actions-list", &answer, input),
        r#"kit/orchard on potting-shed
  FROM                   TO
  /home/kit/src/orchard  /home/kit/archive/orchard
  /home/kit/src/pears    /home/kit/archive/pears
  Only here: 2 changed files, 2 stashes (On main: grafts and cuttings; 1 more), 1 unpushed branch
  (feat/quince)

The whole folder moves, ignored files too. A program using it can break.
FleetFrog adds a number if something is already there.
The last scan doesn't count ignored files, or changes in linked worktrees.
Archive it with fleetfrog actions run archive --target orchard
Put it back later with fleetfrog actions unarchive --target orchard
"#
    );
}

#[test]
fn archiving_names_the_clones_it_would_break() {
    let mut copy = stored("orchard", Value::Null);
    copy["borrowingClones"] = json!({"items": ["/shed"], "total": 1});
    let input = json!({"area": "archive", "target": "orchard"});
    let shown = at(200, "actions-list", &json!({"current": [copy]}), input);
    assert!(
        shown.contains("Another clone borrows Git history from this copy, and breaks if you archive it: /shed\n"),
        "{shown}"
    );

    let shared = json!({"current": [{"inspectionId": "i", "path": "/orchard",
        "beforeBytes": 9, "keptBytes": 4, "files": 1, "excluded": [], "kept": [],
        "borrowingClones": {"items": ["/shed"], "total": 1}}]});
    let input = json!({"area": "share-archive", "target": "i"});
    let shown = at(200, "actions-list", &shared, input);
    assert!(
        shown.contains("breaks if you archive it: /shed\n"),
        "{shown}"
    );
}

#[test]
fn archiving_several_repos_groups_the_ones_that_cannot_move() {
    let offline = json!("potting-shed is offline. Reconnect it first.");
    let mut unread = stored("greenhouse", Value::Null);
    unread["localWork"] = Value::Null;
    let answer = json!({"current": [
        stored("orchard", offline.clone()), unread, stored("pond", offline),
    ]});
    let input = json!({"area": "archive", "target": "all"});
    let shown = at(100, "actions-list", &answer, input);
    assert!(shown.contains("unknown, the last scan failed"), "{shown}");
    assert!(shown.contains("  kit/orchard, kit/pond\n"), "{shown}");
    assert!(
        shown.ends_with("fleetfrog actions archive --target remote:github.com/kit/greenhouse\n"),
        "{shown}"
    );
}

fn trashed(tag: &str, name: &str) -> Value {
    json!({
        "machineId": "m-1", "machine": "potting-shed", "repositoryKey": "remote:github.com/kit/orchard",
        "item": if tag == "Checkout" {
            json!({"_tag": tag, "id": name})
        } else {
            json!({"_tag": tag, "path": "/home/kit/src/orchard", "ref": format!("refs/{name}")})
        },
        "commit": "33d6257e1795cc31", "name": name, "trashedAt": "2026-06-07T02:00:00Z",
        "keptUntil": "2026-06-12T02:00:00Z", "blocked": null,
    })
}

#[test]
fn the_trash_says_where_things_go_back_to_and_when_they_are_deleted() {
    let answer = json!({"current": [trashed("Checkout", "/home/kit/src/orchard")]});
    let input = json!({"area": "restore", "target": "all"});
    assert_eq!(
        at(80, "actions-list", &answer, input),
        r#"Folders
GOES BACK TO           MACHINE       TRASHED  DELETED
/home/kit/src/orchard  potting-shed  3d ago   in 2d

Put it back with fleetfrog actions run restore --target all
FleetFrog picks another name if the old one is taken.
"#
    );
}

fn inspected() -> Value {
    json!({
        "machineId": "m-1", "name": "potting-shed", "path": "/home/kit/src/orchard",
        "blocked": null, "state": "Checked", "nothingUnique": false, "sizeBytes": 2_000_000,
        "remote": {"_tag": "Fetched"}, "unpushedCommits": 0, "unpushedTags": 0,
        "unpushedBranches": [{"name": "feat/quince", "commits": 3}], "operation": null,
        "submodules": 0, "changedFiles": 0, "untrackedFiles": 0, "brokenWorktrees": 0,
        "ignored": {"items": [{"path": ".env", "sizeBytes": 120}], "total": 1},
        "caches": [{"path": "node_modules", "sizeBytes": 1_000_000}], "deletionProblem": null,
        "stashes": {"total": 1, "messages": ["On main: grafts"]},
        "linkedWorktrees": [{"path": "/home/kit/src/pears", "branch": "feat/pears"}],
        "deletedForGoodAfterDays": 30,
    })
}

#[test]
fn trashing_names_everything_only_that_copy_holds() {
    let answer = json!({"current": inspected()});
    let input = json!({"area": "trash", "target": "i-1"});
    let shown = at(80, "actions-list", &answer, input);
    for part in [
        "feat/quince  3 commits",
        ".env  120 B",
        "Stashes, as of the last scan\n  On main: grafts",
        "Linked worktrees that go with it\n  /home/kit/src/pears  feat/pears",
        "It has a linked worktree, which this didn't check.",
        "FleetFrog deletes it for good after 30\ndays.",
        "remove-caches=true",
        "fleetfrog actions run trash --target i-1",
        "fleetfrog actions restore --target m-1",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
}

#[test]
fn clearing_caches_when_trashing_requests_approval() {
    let shown = settings::review(
        &plain(200),
        "trash",
        &json!({"current": inspected()}),
        &json!({"inspectionId": "i-1", "removeCaches":true}),
        &Value::Null,
    );
    assert!(
        shown.contains("Ask to move this copy to the Trash and permanently delete its caches?"),
        "{shown}"
    );
}

fn inspected_to_delete() -> Value {
    let mut inspection = with_names(inspected());
    inspection["stashes"] = json!(1);
    inspection["linkedWorktrees"] = json!(0);
    inspection
}

fn with_names(mut inspection: Value) -> Value {
    inspection["names"] = json!({
        "commitsOnNoBranch": {"items": ["a1b2c3d Try a sensor"], "total": 1},
        "changed": {"items": ["src/gate.ts"], "total": 1},
        "untracked": {"items": ["notes.md"], "total": 3},
        "stashes": {"items": ["On main: cuttings"], "total": 1},
        "droppedStashes": {"items": ["On main: old fence"], "total": 1},
    });
    inspection
}

#[test]
fn asking_to_delete_a_copy_for_good_names_what_it_would_lose() {
    let answer = json!({"current": inspected_to_delete()});
    let input = json!({"area": "delete-copy", "target": "i-1"});
    let shown = at(80, "actions-list", &answer, input);
    for part in [
        "Unpushed commits on no branch\n  a1b2c3d Try a sensor",
        "Changed files\n  src/gate.ts",
        "Untracked files\n  notes.md\n  and 2 the machine didn't name",
        "\nStashes\n  On main: cuttings",
        "Stashes in the Trash\n  On main: old fence",
        ".env  120 B",
        "This skips the Trash, so nothing here can be put back.",
        "Ask to delete it for good with fleetfrog actions run delete-copy --target i-1",
        "Nothing is deleted until you approve it.",
        "fleetfrog actions trash --target i-1",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    let shown = settings::review(
        &plain(200),
        "delete-copy",
        &answer,
        &json!({"inspectionId": "i-1"}),
        &Value::Null,
    );
    assert!(
        shown.ends_with("Ask to delete /home/kit/src/orchard on potting-shed for good? Nothing is deleted until you approve it.\n"),
        "{shown}"
    );
}

#[test]
fn a_copy_that_cannot_be_deleted_says_why_and_offers_no_command() {
    let mut refused = inspected_to_delete();
    refused["blocked"] = json!("Remove its linked worktrees first.");
    let input = json!({"area": "delete-copy", "target": "i-1"});
    let shown = at(80, "actions-list", &json!({"current": refused}), input);
    assert!(
        shown.ends_with("Remove its linked worktrees first.\n"),
        "{shown}"
    );
}

#[test]
fn emptying_the_trash_asks_about_each_item_by_name() {
    let mut offline = trashed("Checkout", "/home/kit/src/barn");
    offline["blocked"] = json!("The machine is offline.");
    let pond = trashed("Checkout", "/home/kit/src/pond");
    let quince = trashed("Branch", "feat/quince");
    let answer = json!({"current": [offline, pond, quince]});
    let input = json!({"area": "empty-trash", "target": "all"});
    let shown = at(80, "actions-list", &answer, input);
    for part in [
        "Ask to delete all 2 for good with",
        "fleetfrog actions run empty-trash --target all\n",
        "Ask for only /home/kit/src/pond with",
        "Nothing is deleted until you approve it.",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    assert!(!shown.contains("GOES BACK"), "{shown}");
    let chosen = |item: &Value| json!({"machineId": "m-1", "item": item["item"]});
    for (items, question) in [
        (
            json!([chosen(&quince)]),
            "Ask to delete the branch feat/quince (33d6257) in /home/kit/src/orchard on potting-shed for good? Nothing is deleted until you approve it.\n",
        ),
        (
            json!([chosen(&pond), chosen(&quince)]),
            "\n\nAsk to delete these 2 for good? Nothing is deleted until you approve it.\n",
        ),
    ] {
        let change = json!({"target": "all", "items": items});
        let shown = settings::review(&plain(200), "empty-trash", &answer, &change, &Value::Null);
        assert!(shown.ends_with(question), "{shown}");
    }
}

#[test]
fn deleting_saved_copies_lists_their_facts_and_requires_explicit_ids() {
    let entry = |id: &str, path: &str, source: &str| {
        let matches = ["a-1", "a-2"]
            .into_iter()
            .filter(|other| *other != id)
            .collect::<Vec<_>>();
        json!({
            "id": id, "machineId": "m-1", "machine": "potting-shed",
            "originalPath": path, "sourceMachine": source,
            "archivedAt": "2026-06-07T02:00:00Z", "storedBytes": 72,
            "matchingIds": matches,
            "checkoutMachines": ["potting-shed", "barn"],
            "deleting": false, "blocked": null,
        })
    };
    let mut deleting = entry("a-3", "/home/kit/src/pond", "potting-shed");
    deleting["deleting"] = json!(true);
    let entries = json!([
        entry("a-1", "/home/kit/src/orchard", "potting-shed"),
        entry("a-2", "/home/kit/src/pears", "barn"),
        deleting,
    ]);
    let input = json!({"area": "delete-archive", "target": "m-1"});
    let shown = at(
        100,
        "actions-list",
        &json!({"current": entries.clone()}),
        input.clone(),
    );
    for part in [
        "/home/kit/src/orchard on potting-shed",
        "3d ago · 72 B · a-1",
        "a-2 had the same files when saved",
        "Checked out on potting-shed, barn",
        "Select this copy to finish deleting it",
        "Ask to delete a saved copy with",
        "fleetfrog actions run delete-archive --target m-1 ids=a-1",
        "To choose several, separate their IDs with commas.",
        "Nothing is deleted until you approve it.",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    assert!(
        !shown.contains("delete-archive --target m-1 ids=a-3"),
        "{shown}"
    );
    let single = settings::review(
        &plain(200),
        "delete-archive",
        &json!({"current": entries.clone()}),
        &json!({"target": "m-1", "ids": ["a-1"]}),
        &Value::Null,
    );
    for part in [
        "/home/kit/src/orchard on potting-shed",
        "3d ago · 72 B · a-1",
        "a-2 had the same files when saved",
        "Checked out on potting-shed, barn",
        "permanently deletes",
        "skips the Trash",
    ] {
        assert!(single.contains(part), "{part}\n{single}");
    }
    assert!(
        single.ends_with(
            "Ask to delete /home/kit/src/orchard on potting-shed for good? Nothing is deleted until you approve it.\n"
        ),
        "{single}"
    );
    assert!(!single.to_lowercase().contains("free"), "{single}");
    let several = settings::review(
        &plain(200),
        "delete-archive",
        &json!({"current": entries}),
        &json!({"target": "m-1", "ids": ["a-1", "a-2"]}),
        &Value::Null,
    );
    assert!(
        several.contains("No identical saved copy found"),
        "{several}"
    );
    assert!(
        several.ends_with(
            "Ask to delete these 2 saved copies for good? Nothing is deleted until you approve it.\n"
        ),
        "{several}"
    );
}

#[test]
fn a_worktree_that_needs_approval_says_what_happens_to_its_files() {
    let mut tree = with_names(inspected_worktree());
    tree["needsApproval"] = json!(true);
    tree["changedFiles"] = json!(1);
    tree["ignored"] = json!({"items": [{"path": ".env", "sizeBytes": 120}], "total": 1});
    let answer = json!({"current": tree});
    let input = json!({"area": "remove-worktree", "target": "i-1"});
    let shown = at(80, "actions-list", &answer, input);
    for part in [
        "src/gate.ts",
        ".env  120 B",
        "Its changes go to a new stash in the repo.",
        "Its ignored files are deleted for good.",
        "Ask to remove it with",
        "Nothing changes until you approve it.",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    let change = json!({"inspectionId": "i-1", "changes": "Discard"});
    let shown = settings::review(
        &plain(200),
        "remove-worktree",
        &answer,
        &change,
        &Value::Null,
    );
    assert!(shown.contains("Its changes go to the Trash."), "{shown}");
    assert!(
        shown.ends_with("Ask to remove the worktree /home/kit/src/pears on potting-shed? Nothing changes until you approve it.\n"),
        "{shown}"
    );
}

#[test]
fn moving_or_forgetting_a_copy_asks_about_that_copy_by_name() {
    let place = json!({"machineId": "m-1", "path": "/home/kit/src/orchard"});
    let mut other = stored("orchard", Value::Null);
    other["machineId"] = json!("m-2");
    other["machine"] = json!("barn");
    let copies = json!([other, stored("orchard", Value::Null)]);
    let items = json!([
        trashed("Checkout", "/home/kit/src/pond"),
        trashed("Branch", "feat/quince")
    ]);
    for (area, current, change, question) in [
        (
            "archive",
            copies.clone(),
            json!({"copies": [place]}),
            "Archive /home/kit/src/orchard on potting-shed?",
        ),
        (
            "unarchive",
            copies,
            json!({"copies": [place]}),
            "Take /home/kit/src/orchard on potting-shed out of the Archive?",
        ),
        (
            "trash",
            inspected(),
            json!({"inspectionId": "i-1"}),
            "Move /home/kit/src/orchard on potting-shed to the Trash?",
        ),
        (
            "restore",
            items,
            json!({"items": [{"machineId": "m-1", "item": trashed("Branch", "feat/quince")["item"]}]}),
            "Put the branch feat/quince (33d6257) in /home/kit/src/orchard on potting-shed back?",
        ),
        (
            "forget",
            json!({"name": "potting-shed", "copies": []}),
            json!({"machineId": "m-1", "path": "/mnt/pond"}),
            "Take /mnt/pond on potting-shed off the list?",
        ),
        (
            "remove-machine",
            json!({"machine": "potting-shed", "copies": 2}),
            json!({"machineId": "m-1"}),
            "Ask to remove potting-shed from FleetFrog? Nothing changes until you approve it.",
        ),
        (
            "automation",
            json!({"emptyTrashDays": 30}),
            json!({"emptyTrashDays": 7, "reason": "The disk is full."}),
            "Ask to save this? Nothing changes until you approve it.",
        ),
        (
            "automation",
            json!({"emptyTrashDays": 30}),
            json!({"emptyTrashDays": 90}),
            "Save this?",
        ),
        (
            "machines",
            json!({"name": "potting-shed", "repos": true}),
            json!({"machineId": "m-1", "repos": false}),
            "Save this for potting-shed?",
        ),
    ] {
        let answer = json!({"current": current});
        let shown = settings::review(&plain(100), area, &answer, &change, &Value::Null);
        assert!(shown.contains(question), "{area}\n{shown}");
        assert!(!shown.contains("barn"), "{area}\n{shown}");
    }
}

#[test]
fn removing_a_machine_says_what_goes_and_what_stays() {
    let answer = json!({"current": {"machineId": "m-1", "machine": "potting-shed", "online": false,
        "hostname": "potting-shed.lan", "copies": 1, "repositories": 1}});
    let input = json!({"area": "remove-machine", "target": "m-1"});
    let shown = at(200, "actions-list", &answer, input);
    for part in [
        "potting-shed, offline",
        "deletes its settings and performance history for good",
        "its 1 copy of 1 repo.",
        "sessions already collected stay",
        "fleetfrog actions run remove-machine --target m-1",
    ] {
        assert!(shown.contains(part), "{shown}");
    }
}

#[test]
fn syncing_to_t3_code_lists_each_change_and_asks_before_any_is_made() {
    let answer = json!({"current": {
        "projects": [{"projectId": "p-1", "name": "Orchard", "machines": [
            {"machineId": "m-1", "changes": [
                {"_tag": "Update", "key": "u", "chosen": true, "renamedFrom": "orchard-api", "icon": true,
                    "folders": [{"path": "/code/orchard-web", "repository": "orchard-web"}],
                    "restores": false, "holdsOtherRepositories": false},
                {"_tag": "Archive", "key": "a", "chosen": true, "title": "orchard-web",
                    "folders": ["/code/orchard-web"], "unfinished": false, "ownSettings": null},
                {"_tag": "Archive", "key": "b", "chosen": true, "title": "orchard-docs",
                    "folders": ["/code/orchard-docs"], "unfinished": true,
                    "ownSettings": {"scripts": [], "defaultModel": false, "newThreads": true, "others": 0}}
            ]},
            {"machineId": "m-2", "changes": [
                {"_tag": "Add", "key": "c", "chosen": false, "beside": "Pears",
                    "folders": [{"path": "/src/orchard", "repository": "orchard"}]}
            ]}
        ]}],
        "machines": [
            {"machineId": "m-1", "label": "potting-shed", "problem": null},
            {"machineId": "m-2", "label": "barn", "problem": null},
            {"machineId": "m-3", "label": "greenhouse", "problem": "Offline"}
        ]
    }});
    let shown = at(
        200,
        "actions-list",
        &answer,
        json!({"area": "sync-to-t3-code"}),
    );
    for part in [
        "Orchard",
        "potting-shed",
        "Update: rename from “orchard-api”, change icon, add /code/orchard-web",
        "Archive “orchard-web”",
        "Archive “orchard-docs”",
        "Unfinished threads stay under this project.",
        "Any custom settings stay with the archived project.",
        "Add with /src/orchard (not included)",
        "greenhouse  Offline.",
        "fleetfrog actions run sync-to-t3-code",
        "Nothing changes until you approve it.",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    assert!(
        !shown.contains("Archive “orchard-docs” (not included)"),
        "{shown}"
    );
    for (change, question) in [
        (json!({}), "Ask to sync 1 project to T3 Code?"),
        (
            json!({"keys": ["u", "a"]}),
            "Ask to sync 2 changes to T3 Code?",
        ),
    ] {
        let shown = settings::review(
            &plain(100),
            "sync-to-t3-code",
            &answer,
            &change,
            &Value::Null,
        );
        assert!(shown.contains(question), "{shown}");
    }
    for (problem, title) in [
        (Value::Null, "T3 Code matches FleetFrog"),
        (json!("Offline"), "No machine is ready to sync"),
    ] {
        let answer = json!({"current": {"projects": [], "machines": [
            {"machineId": "m-1", "label": "barn", "problem": problem}
        ]}});
        let shown = at(
            200,
            "actions-list",
            &answer,
            json!({"area": "sync-to-t3-code"}),
        );
        assert!(shown.contains(title), "{shown}");
        assert!(!shown.contains("actions run"), "{shown}");
    }
}

#[test]
fn a_setting_that_needs_approval_gives_its_link_instead_of_saying_it_was_saved() {
    let answer = json!({"applied": "ApprovalRequested", "result": {"requestId": "r-1",
        "state": "Waiting", "link": "https://hub.example/approve/r-1",
        "expiresAt": "2026-05-05T04:00:00Z"}});
    let input = json!({"area": "automation", "changes": ["empty-trash-days=7"]});
    let shown = at(100, "settings-set", &answer, input);
    assert!(shown.contains("https://hub.example/approve/r-1"), "{shown}");
    assert!(!shown.contains("Saved"), "{shown}");
}

#[test]
fn a_saved_text_file_is_shown_exactly_as_it_was_saved() {
    let long = "pear ".repeat(40);
    let answer = json!({"item": "i", "version": 1, "latestVersion": 1,
        "link": "https://hub.example/i", "file": {"path": "press.sh", "size": 9},
        "content": {"text": format!("two  spaces\n\ttab\u{1b}[31m\n{long}\n  end")}});
    let input = json!({"item": "Press", "path": "press.sh"});
    let shown = at(40, "library-show", &answer, input);
    assert!(
        shown.contains(&format!("\ntwo  spaces\n\ttab\n{long}\n  end\n")),
        "{shown}"
    );
}

#[test]
fn switch_review_names_untracked_files_git_will_replace() {
    let answer = json!({"current": [{
        "machineId":"lab", "repositoryKey":"orchard", "path":"/work/orchard",
        "branches":[{"name":"feature"}], "untrackedReplacements":["src/lid.ts"],
        "changes":{"changed":[{"path":"src/lid.ts"}],"untracked":["src/lid.ts","notes"]}
    }]});
    let change =
        json!({"machineId":"lab", "path":"/work/orchard", "branch":"feature", "stashChanges":true});
    let shown = settings::review(&plain(80), "switch", &answer, &change, &Value::Null);
    assert!(
        shown.contains("replace") && shown.contains("src/lid.ts"),
        "{shown}"
    );
    assert!(!shown.contains("notes"), "{shown}");
}

#[test]
fn a_failed_switch_shows_where_to_find_stashed_changes() {
    let answer = json!({"current": {
        "batch":{"id":"b","kind":"Switch","scope":{"_tag":"Checkout","repositoryName":"Orchard","machineName":"Lab"},"counts":{"Failed":1},"machineNames":["Lab"]},
        "runs":[{"machineName":"Lab","path":"/work/copies/orchard","state":{"_tag":"Finished","outcome":{"_tag":"Failed"}}}],
        "recovery":"Run git stash list in the original checkout."
    }});
    let shown = at(
        40,
        "actions-list",
        &answer,
        json!({"area":"batch","target":"b"}),
    );
    assert!(shown.contains("/work/copies/orchard on Lab."), "{shown}");
    assert!(
        shown
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .contains("git stash list"),
        "{shown}"
    );
}

#[test]
fn two_stashes_with_one_name_can_be_told_apart() {
    let mut other = trashed("Stash", "On main: grafts");
    other["commit"] = json!("bf8c116c597647d3");
    let answer = json!({"current": [trashed("Stash", "On main: grafts"), other]});
    let input = json!({"area": "restore", "target": "all"});
    let shown = at(80, "actions-list", &answer, input);
    for part in ["33d6257", "bf8c116", "/home/kit/src/orchard"] {
        assert!(shown.contains(part), "{shown}");
    }
}

#[test]
fn restoring_several_items_names_each_one_in_full() {
    let copy = |folder: &str| {
        let mut item = trashed("Branch", "feat/quince");
        item["item"]["path"] = json!(format!("/home/kit/{folder}/a/long/way/down/orchard"));
        item
    };
    let current = json!([copy("spring"), copy("autumn")]);
    let change = json!({"items": current});
    let answer = json!({"current": current});
    let shown = settings::review(&plain(40), "restore", &answer, &change, &Value::Null);
    let joined = shown.replace('\n', "");
    for part in [
        "/spring/a/long/way/down/orchard",
        "/autumn/a/long/way/down/orchard",
    ] {
        assert!(joined.contains(part), "{shown}");
    }
    assert!(shown.ends_with("Put these 2 back?\n"), "{shown}");
}

fn branch(name: &str, standing: &str, only_here: u64, blocked: Value) -> Value {
    json!({
        "machineId": "m-1", "machine": "potting-shed", "path": "/home/kit/src/orchard",
        "repositoryKey": "remote:github.com/kit/orchard", "name": name,
        "sha": "33d6257e1795cc31", "subject": "Graft the pear", "blocked": blocked,
        "committedAt": "2026-06-07T02:00:00Z", "isDefault": name == "main",
        "standing": standing, "commitsOnlyHere": only_here,
    })
}

fn kept_branch(name: &str) -> Value {
    json!({
        "machineId": "m-1", "machine": "potting-shed", "path": "/home/kit/src/orchard",
        "repositoryKey": "remote:github.com/kit/orchard", "name": name, "sha": null,
        "blocked": "The Cleanup settings ignore this branch.",
    })
}

fn stash(message: &str, sha: &str) -> Value {
    json!({
        "machineId": "m-1", "machine": "potting-shed", "path": "/home/kit/src/orchard",
        "repositoryKey": "remote:github.com/kit/orchard", "index": 0, "sha": sha,
        "message": message, "blocked": null,
    })
}

fn inspected_worktree() -> Value {
    json!({
        "machineId": "m-1", "name": "potting-shed", "path": "/home/kit/src/pears",
        "repositoryPath": "/home/kit/src/orchard", "blocked": null, "state": "Checked",
        "sha": "33d6257e1795cc31", "missing": null, "branch": "feat/pears", "locked": null,
        "changedFiles": 0, "untrackedFiles": 0, "unreachableCommits": 0, "nestedRepository": null,
        "ignored": {"items": [], "total": 0},
        "caches": [{"path": "node_modules", "sizeBytes": 1_000_000}],
    })
}

#[test]
fn branches_with_work_only_here_stand_out_from_the_ones_that_are_safe_to_delete() {
    let answer = json!({"current": [
        branch("feat/quince", "LocalOnly", 3, Value::Null),
        branch("old-gate", "Merged", 0, Value::Null),
        kept_branch("develop"), kept_branch("release"),
    ]});
    let input = json!({"area": "delete-branches", "target": "orchard"});
    assert_eq!(
        at(100, "actions-list", &answer, input.clone()),
        concat!(
            "BRANCH       ITS WORK              LAST COMMIT  MACHINE       FOLDER\n",
            "feat/quince  only here: 3 commits  3d ago       potting-shed  /home/kit/src/orchard\n",
            "old-gate     merged                3d ago       potting-shed  /home/kit/src/orchard\n",
            "\n",
            "Branches that stay\n",
            "develop, release\n",
            "  /home/kit/src/orchard on potting-shed: The Cleanup settings ignore this branch.\n",
            "\n",
            "This is from the last scan, which leaves some out if there are many.\n",
            "Delete old-gate (33d6257) in /home/kit/src/orchard on potting-shed with\n",
            "  fleetfrog actions run delete-branches --target orchard 'branches=[{\"machineId\":\"m-1\",\"name\":\"old-gate\",\"path\":\"/home/kit/src/orchard\",\"sha\":\"33d6257e1795cc31\"}]'\n",
            "Add --json to see what to give for the others.\n",
        )
    );
    let mut screen = plain(100);
    screen.accent = Some(Accent::Either);
    let shown = text("actions-list", &answer, &input, &screen);
    assert!(
        shown.contains(&screen.paint(
            crate::client::terminal::Tone::Warning,
            "only here: 3 commits"
        )),
        "{shown}"
    );
}

#[test]
fn stashes_are_told_apart_by_commit_and_say_how_to_drop_one() {
    let answer = json!({"current": [
        stash("On main: grafts", "33d6257e1795cc31"), stash("On main: grafts", "bf8c116c597647d3"),
    ]});
    let input = json!({"area": "drop-stashes", "target": "orchard"});
    assert_eq!(
        at(100, "actions-list", &answer, input),
        concat!(
            "STASH            COMMIT   MACHINE       FOLDER\n",
            "On main: grafts  33d6257  potting-shed  /home/kit/src/orchard\n",
            "On main: grafts  bf8c116  potting-shed  /home/kit/src/orchard\n",
            "\n",
            "This is from the last scan, which leaves some out if there are many.\n",
            "Drop On main: grafts (33d6257) in /home/kit/src/orchard on potting-shed with\n",
            "  fleetfrog actions run drop-stashes --target orchard 'stashes=[{\"machineId\":\"m-1\",\"path\":\"/home/kit/src/orchard\",\"sha\":\"33d6257e1795cc31\"}]'\n",
            "Add --json to see what to give for the others.\n",
        )
    );
}

#[test]
fn removing_a_worktree_names_its_caches_and_the_branch_that_stays() {
    let input = json!({"area": "remove-worktree", "target": "i-1"});
    let shown = |tree: Value| at(80, "actions-list", &json!({"current": tree}), input.clone());
    assert_eq!(
        shown(inspected_worktree()),
        concat!(
            "/home/kit/src/pears on potting-shed\n",
            "\n",
            "Found no work that's only in this folder.\n",
            "\n",
            "Also here\n",
            "  1 folder that tools rebuild, 1.0 MB\n",
            "\n",
            "Folders that tools rebuild\n",
            "  node_modules  1.0 MB\n",
            "\n",
            "Its folder is deleted, with anything that tools rebuild. The branch feat/pears\n",
            "stays in /home/kit/src/orchard.\n",
            "Commits it left behind earlier, such as on another detached HEAD, aren't saved.\n",
            "\n",
            "Remove it with fleetfrog actions run remove-worktree --target i-1\n",
        )
    );
    let mut refused = inspected_worktree();
    refused["blocked"] =
        json!("A rebase is in progress. Finish or abort it, then inspect it again.");
    let refused = shown(refused);
    assert!(
        refused.contains("It's on the branch feat/pears of /home/kit/src/orchard."),
        "{refused}"
    );
    assert!(refused.contains("A rebase is in progress."), "{refused}");
    assert!(!refused.contains("actions run"), "{refused}");
    let mut detached = inspected_worktree();
    detached["branch"] = Value::Null;
    detached["unreachableCommits"] = json!(2);
    let detached = shown(detached);
    assert!(
        detached.contains("to the Trash as a branch, up to 33d6257."),
        "{detached}"
    );
}

#[test]
fn tidying_asks_about_the_chosen_items_by_name_and_says_it_started() {
    let branches = json!([
        branch("feat/quince", "LocalOnly", 3, Value::Null),
        branch("old-gate", "Merged", 0, Value::Null),
        branch("feat/pears", "Merged", 0, Value::Null),
    ]);
    let pick = |name: &str| {
        json!({"machineId": "m-1", "path": "/home/kit/src/orchard", "name": name,
            "sha": "33d6257e1795cc31"})
    };
    let grafts = stash("On main: grafts", "bf8c116c597647d3");
    for (area, applied, current, change, question, started) in [
        (
            "delete-branches",
            "DeleteBranches",
            branches.clone(),
            json!({"branches": [pick("feat/quince")]}),
            "3 commits are only on potting-shed.\n\nDelete the branch feat/quince (33d6257) in /home/kit/src/orchard on potting-shed? It goes to the\nTrash there.\n",
            "Started moving branches to the Trash.",
        ),
        (
            "delete-branches",
            "DeleteBranches",
            branches,
            json!({"branches": [pick("feat/quince"), pick("old-gate")]}),
            "feat/quince (33d6257) in /home/kit/src/orchard on potting-shed\n  3 commits are only on potting-shed.\nold-gate (33d6257) in /home/kit/src/orchard on potting-shed\n\nDelete these 2 branches? They go to the Trash on their machine.\n",
            "Started moving branches to the Trash.",
        ),
        (
            "delete-branches",
            "DeleteBranches",
            json!([branch("main", "Pushed", 0, Value::Null)]),
            json!({"branches": [pick("main")]}),
            "This is the default branch.\n\nDelete the branch main (33d6257) in /home/kit/src/orchard on potting-shed? It goes to the Trash\nthere.\n",
            "Started moving branches to the Trash.",
        ),
        (
            "drop-stashes",
            "DropStashes",
            json!([stash("On main: cuttings", "33d6257e1795cc31"), grafts]),
            json!({"stashes": [{"machineId": "m-1", "path": "/home/kit/src/orchard", "sha": "bf8c116c597647d3"}]}),
            "Drop the stash On main: grafts (bf8c116) in /home/kit/src/orchard on potting-shed? It goes to the\nTrash there.\n",
            "Started moving stashes to the Trash.",
        ),
        (
            "remove-worktree",
            "RemoveWorktree",
            inspected_worktree(),
            json!({"inspectionId": "i-1"}),
            "\n\nRemove the worktree /home/kit/src/pears on potting-shed?\n",
            "Started removing the worktree.",
        ),
    ] {
        let shown = settings::review(
            &plain(100),
            area,
            &json!({"current": current}),
            &change,
            &Value::Null,
        );
        assert!(shown.ends_with(question), "{area}\n{shown}");
        let input = json!({"area": area, "target": "orchard"});
        let shown = at(
            80,
            "actions-run",
            &json!({"applied": applied, "batchId": "b-1"}),
            input,
        );
        assert!(
            shown.starts_with(started) && shown.contains("--target b-1"),
            "{shown}"
        );
    }
}

#[test]
fn tidying_without_a_target_says_what_to_choose() {
    for (area, words) in [
        ("delete-branches", "its branches"),
        ("drop-stashes", "its stashes"),
    ] {
        let answer =
            json!({"current": [{"key": "remote:github.com/kit/orchard", "label": "orchard"}]});
        let shown = at(80, "actions-list", &answer, json!({"area": area}));
        assert!(
            shown.starts_with("Choose a repo, a machine or all."),
            "{shown}"
        );
        assert!(shown.contains(words), "{shown}");
    }
}

#[test]
fn a_branch_that_moved_since_it_was_listed_is_never_left_out_of_the_question() {
    let current = json!([branch("old-gate", "Merged", 0, Value::Null)]);
    let pick = |name: &str, sha: &str| json!({"machineId": "m-1", "path": "/home/kit/src/orchard", "name": name, "sha": sha});
    let change = json!({"branches": [
        pick("old-gate", "33d6257e1795cc31"), pick("feat/quince", "bf8c116c597647d3"),
    ]});
    let shown = settings::review(
        &plain(100),
        "delete-branches",
        &json!({"current": current}),
        &change,
        &Value::Null,
    );
    assert!(shown.contains("feat/quince"), "{shown}");
}

#[test]
fn what_stays_names_its_folder_and_any_work_only_on_that_machine() {
    let offline = "The machine is offline.";
    let mut elsewhere = kept_branch("develop");
    elsewhere["path"] = json!("/home/kit/src/orchard-two");
    let answer = json!({"current": [
        kept_branch("develop"), elsewhere, branch("feat/quince", "LocalOnly", 3, json!(offline)),
    ]});
    let shown = at(
        80,
        "actions-list",
        &answer,
        json!({"area": "delete-branches", "target": "orchard"}),
    );
    for words in [
        "/home/kit/src/orchard on potting-shed:",
        "/home/kit/src/orchard-two on potting-shed:",
        "feat/quince (only here: 3 commits)",
    ] {
        assert!(shown.contains(words), "{shown}");
    }

    let mut kept = stash("On main: grafts", "33d6257e1795cc31");
    kept["blocked"] = json!(offline);
    let shown = at(
        80,
        "actions-list",
        &json!({"current": [kept]}),
        json!({"area": "drop-stashes", "target": "orchard"}),
    );
    assert!(shown.contains("On main: grafts (33d6257)"), "{shown}");
}

#[test]
fn a_narrow_terminal_without_colour_still_says_which_branches_are_only_here() {
    let mut long = branch(
        "feat/graft-every-pear-in-the-orchard-by-june",
        "LocalOnly",
        3,
        Value::Null,
    );
    long["machine"] = json!("potting-shed-by-gate");
    long["path"] = json!("/home/kit/src/growers/shared/orchard-with-a-very-long-name");
    let shown = at(
        80,
        "actions-list",
        &json!({"current": [long]}),
        json!({"area": "delete-branches", "target": "orchard"}),
    );
    let row = shown.lines().nth(1).unwrap();
    assert!(row.contains("only here"), "{shown}");
}

#[test]
fn asking_to_delete_a_project_shows_what_it_holds_and_keeps_its_name_on_one_line() {
    let answer = json!({"current": {
        "projectId": "p-1", "name": "Orchard\nand greenhouse",
        "openProblems": 1, "links": 2
    }});
    let input = json!({"area": "delete-project", "target": "p-1"});
    let shown = at(80, "actions-list", &answer, input);
    for part in [
        "Orchard and greenhouse",
        "1 open problem · 2 links",
        "Ask to delete it for good with fleetfrog actions run delete-project --target p-1",
        "Files, Library items and sessions stay.",
        "Nothing is deleted until you approve it.",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    assert!(!shown.contains("Orchard\nand greenhouse"), "{shown}");
    let shown = settings::review(
        &plain(240),
        "delete-project",
        &answer,
        &json!({"projectId": "p-1"}),
        &Value::Null,
    );
    assert!(
        shown.ends_with(
            "Ask to permanently delete the project Orchard and greenhouse? It has 1 open problem and 2 links. Files, Library items and sessions stay. Nothing is deleted until you approve it.\n"
        ),
        "{shown}"
    );
}

#[test]
fn asking_to_delete_a_problem_names_its_project_and_reports() {
    let answer = json!({"current": {
        "recordId": "r-1", "title": "The pear press needs a warm start",
        "project": "Orchard", "reports": 3
    }});
    let input = json!({"area": "delete-record", "target": "r-1"});
    let shown = at(80, "actions-list", &answer, input);
    for part in [
        "The pear press needs a warm start",
        "Problem in Orchard · 3 reports",
        "Ask to delete it for good with fleetfrog actions run delete-record --target r-1",
        "Deleting a problem deletes all its reports and updates.",
        "Nothing is deleted until you approve it.",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    let shown = settings::review(
        &plain(240),
        "delete-record",
        &answer,
        &json!({"recordId": "r-1"}),
        &Value::Null,
    );
    assert!(
        shown.ends_with(
            "Ask to permanently delete the problem The pear press needs a warm start from Orchard? It has 3 reports. Deleting a problem deletes all its reports and updates. Nothing is deleted until you approve it.\n"
        ),
        "{shown}"
    );
}

#[test]
fn asking_to_delete_a_session_shows_its_start_time_copies_and_subagents() {
    let session = "8a72b4e2-5409-8624-ace2-d80629dc22c7";
    let answer = json!({"current": {
        "session": session, "startedAt": "2026-06-10T01:00:00Z",
        "copies": 2, "subagents": 3
    }});
    let input = json!({"area": "delete-session", "target": session});
    let shown = at(80, "actions-list", &answer, input.clone());
    let command = format!("fleetfrog actions run delete-session --target {session}");
    for part in [
        session,
        "started 1h ago · 2 other copies · 3 subagents",
        "Ask to delete it for good with",
        command.as_str(),
        "Collection stops even if work continues.",
        "Nothing is deleted until you approve it.",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    let shown = settings::review(
        &plain(240),
        "delete-session",
        &answer,
        &json!({"session": session}),
        &Value::Null,
    );
    assert!(
        shown.ends_with(
            "Ask to permanently delete the session 8a72b4e2-5409-8624-ace2-d80629dc22c7? It has 2 other copies and 3 subagents. Collection stops even if work continues. Nothing is deleted until you approve it.\n"
        ),
        "{shown}"
    );
    let mut unknown = answer;
    unknown["current"]["startedAt"] = Value::Null;
    let shown = at(80, "actions-list", &unknown, input);
    assert!(shown.contains("start time unknown"), "{shown}");
}

#[test]
fn choosing_a_library_version_lists_versions_and_asks_about_that_version() {
    let answer = json!({"current": {
        "item": "i-1", "title": "Notes",
        "versions": [
            {"version": 2, "kind": "document", "file": "notes/pears.md", "files": 2, "size": 2048.0},
            {"version": 1, "kind": "document", "file": "notes/old.md", "files": 1, "size": 1024.0}
        ]
    }});
    let input = json!({"area": "library-version", "target": "i-1"});
    let shown = at(120, "actions-list", &answer, input);
    for part in [
        "Notes, 2 versions",
        "notes/pears.md",
        "2.0 KB",
        "Ask to delete one version for good with fleetfrog actions run library-version --target i-1 version=2",
        "This skips the Trash, so it can't be put back.",
        "Nothing is deleted until you approve it.",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    let shown = settings::review(
        &plain(240),
        "library-version",
        &answer,
        &json!({"item": "i-1", "version": 2}),
        &Value::Null,
    );
    assert!(
        shown.ends_with(
            "Ask to permanently delete version 2 of Notes (document, notes/pears.md, 2 files, 2.0 KB)? This skips the Trash, so it can't be put back. Nothing is deleted until you approve it.\n"
        ),
        "{shown}"
    );
}

#[test]
fn cache_measurements_offer_cleanup_only_for_available_tools() {
    let answer = json!({"_tag":"Measured", "caches":[
        {"tool":"pnpm","path":"/store/v11","otherPaths":["/cache/pnpm"],"bytes":13000000000_u64,"stamp":"first","blocked":"Reconnect the drive."},
        {"tool":"go","path":"/go","otherPaths":[],"bytes":3200000000_u64,"stamp":"second"}
    ]});
    let shown = at(180, "caches-list", &answer, json!({"machine":"basket"}));
    for part in [
        "pnpm store",
        "13 GB",
        "/cache/pnpm",
        "Reconnect the drive.",
        "Go build cache",
        "fleetfrog caches cleanup --machine basket --tool go --stamp second",
    ] {
        assert!(shown.contains(part), "{part} missing from {shown}");
    }
    assert!(!shown.contains("--tool pnpm"), "{shown}");
}

#[test]
fn package_cache_requests_include_the_outcome_and_measured_sizes() {
    let answer = json!({"current":[
        {"requestId":"r-1","action":"CleanPackageCache","name":"pnpm store","state":"Failed",
         "cache":{"beforeBytes":13000000000_u64,"result":{"_tag":"Skipped","nowBytes":13000000000_u64,"message":"Finish installing first."}}},
        {"requestId":"r-2","action":"CleanPackageCache","name":"Go build cache","state":"Done",
         "cache":{"beforeBytes":3200000000_u64,"result":{"_tag":"Cleaned","nowBytes":0}}}
    ]});
    let shown = at(100, "actions-list", &answer, json!({"area":"requests"}));
    for part in [
        "Clean up the pnpm store",
        "Skipped",
        "Finish installing first.",
        "Before 13 GB",
        "Now 13 GB",
        "Before 3.2 GB",
        "Now 0 bytes",
    ] {
        assert!(shown.contains(part), "{part} missing from {shown}");
    }
    assert!(!shown.contains("failed"), "{shown}");
}

#[test]
fn finished_requests_distinguish_confirmed_and_unconfirmed_changes() {
    let answer = json!({"current":[
        {"requestId":"r-1","action":"CleanContainers","name":"2 containers","state":"Partial",
        "cleanup":{"deleted":["web"],"notDeleted":["worker"],"unknown":[],"problem":"Docker refused."}},
        {"requestId":"r-2","action":"CleanContainers","name":"backup","state":"Unknown",
        "cleanup":{"deleted":[],"notDeleted":[],"unknown":["backup"],"problem":"Check Docker."}},
        {"requestId":"r-3","action":"SyncToT3Code","name":"2 projects","state":"Failed",
        "problem":"barn: FleetFrog couldn't confirm 2 changes.\npotting-shed: FleetFrog couldn't confirm 1 change."}
    ]});
    let shown = at(80, "actions-list", &answer, json!({"area":"requests"}));
    for part in [
        "Deleted web",
        "Not deleted: worker",
        "Docker refused.",
        "Unconfirmed: backup",
        "Check Docker.",
        "Sync to T3 Code: 2 projects",
        "Approved, with changes to check",
        "barn: FleetFrog couldn't confirm 2 changes.",
        "potting-shed: FleetFrog couldn't confirm 1 change.",
    ] {
        assert!(shown.contains(part), "{part} missing from {shown}");
    }
}

#[test]
fn requests_distinguish_each_kind_of_deletion_and_keep_names_on_one_line() {
    let answer = json!({"current": [
        {"requestId": "r-1", "action": "DeleteProject", "name": "Orchard\nand more",
            "state": "Waiting", "requestedAt": "2026-06-10T01:00:00Z"},
        {"requestId": "r-2", "action": "DeleteRecord", "name": "Fix pear press",
            "state": "Waiting", "requestedAt": "2026-06-10T01:00:00Z"},
        {"requestId": "r-3", "action": "DeleteSession",
            "name": "8a72b4e2 · 2026-06-10T01:00:00Z",
            "state": "Waiting", "requestedAt": "2026-06-10T01:00:00Z"},
        {"requestId": "r-5", "action":"ClearRebuildable", "name":"build files", "machine":"Studio",
            "state":"Waiting","requestedAt":"2026-06-10T01:00:00Z"},
        {"requestId": "r-4", "action": "DeleteLibraryVersion", "name": "Notes · version 2",
            "state": "Waiting", "requestedAt": "2026-06-10T01:00:00Z"}
    ]});
    let shown = at(300, "actions-list", &answer, json!({"area": "requests"}));
    for part in [
        "Permanently delete the project Orchard and more",
        "Permanently delete the problem Fix pear press",
        "Permanently delete the session 8a72b4e2 · 2026-06-10T01:00:00Z",
        "Permanently delete Notes · version 2",
        "Clear build files on Studio",
    ] {
        assert!(shown.contains(part), "{part}\n{shown}");
    }
    assert!(!shown.contains("Orchard\nand more"), "{shown}");
}

#[test]
fn a_machine_pull_hint_preserves_the_scope_and_explains_an_empty_preview() {
    let input = json!({"area": "pull", "target": "orchard"});
    let ready = json!({
        "reviewedMachine": "m-1",
        "current": [{
            "machineId": "m-1", "repositoryKey": "remote:example.test/orchard",
            "path": "/work/orchard", "blocked": null
        }]
    });
    let empty = json!({"reviewedMachine": "m-1", "current": []});

    let shown = at(80, "actions-list", &ready, input.clone());
    assert!(
        shown.contains("fleetfrog actions run pull --target orchard machine-id=m-1"),
        "{shown}"
    );
    let shown = at(80, "actions-list", &empty, input);
    assert!(
        shown.contains("No copies of this repo on that machine."),
        "{shown}"
    );
}

#[test]
fn project_groups_show_ids_members_and_terminal_field_names() {
    let first = "aaaaaaaa-0000-4000-8000-000000000001";
    let empty = "aaaaaaaa-0000-4000-8000-000000000002";
    let project = "bbbbbbbb-0000-4000-8000-000000000003";
    let shown = at(
        80,
        "settings-list",
        &json!({
            "current": {
                "revision": 3,
                "groups": [{"id":first, "name":"Garden"}, {"id":empty, "name":"Office"}],
                "appearances": [
                    {"projectId":project,"groupId":first,"revision":2,"icon":"tree-pine"},
                    {"projectId":"ungrouped","groupId":null,"revision":1,"icon":null}
                ]
            },
            "help":"SetProjectAppearance takes groupId (null for none)."
        }),
        json!({"area":"project-groups"}),
    );
    let (garden, office) = shown.split_once("Office").unwrap();
    for part in ["Garden", first, project, "tree-pine"] {
        assert!(garden.contains(part), "{part} missing from {shown}");
    }
    for part in [empty, "ungrouped", "group-id"] {
        assert!(office.contains(part), "{part} missing from {shown}");
    }
    assert!(!shown.contains("groupId"), "{shown}");
}

#[test]
fn connection_and_backup_views_show_status_and_only_suggest_valid_changes() {
    let list = |area: &str, current: Value| {
        at(
            100,
            if area == "requests" {
                "actions-list"
            } else {
                "settings-list"
            },
            &json!({"current":current,"help":"Review this on the hub."}),
            json!({"area":area}),
        )
    };
    let about = list(
        "about",
        json!({"hubVersion":"1.4.0","hubCommit":null,"machines":3,"databaseBytes":16_000_000}),
    );
    assert!(
        about.contains("1.4.0") && about.contains("16 MB") && !about.contains("settings set"),
        "{about}"
    );
    let updates = |newer: Value| {
        list(
            "updates",
            json!({"hubVersion":"1.4.0","newerVersion":newer}),
        )
    };
    assert!(updates(Value::Null).contains("FleetFrog 1.4.0 is up to date."));
    assert!(updates(json!("1.5.0")).contains("FleetFrog 1.5.0 is available. This hub runs 1.4.0."));
    let alerts =
        |alerts: Value, off: Value| list("alerts", json!({ "alerts": alerts, "turnedOff": off }));
    let listed = alerts(
        json!([
            {"id":"alert-1","title":"Disk nearly full on barn","condition":"disk-nearly-full","subject":"barn/root","dismissed":false},
            {"id":"alert-2","title":"Atlas is offline","condition":"server-offline","subject":"atlas","dismissed":true},
        ]),
        json!([
            {"condition":"server-offline","subject":"press","title":"Press is offline"},
            {"condition":"backup-failed","title":null},
        ]),
    );
    for detail in [
        "Disk nearly full on barn",
        "alert-2",
        "Dismissed",
        "fleetfrog settings set alerts id=alert-1 dismissed=true",
        "fleetfrog settings set alerts condition=disk-nearly-full on=false",
        "Press is offline",
        "Everywhere",
        "backup-failed",
        "fleetfrog settings set alerts condition=server-offline subject=press on=true",
    ] {
        assert!(listed.contains(detail), "{detail:?} missing from {listed}");
    }
    let barn = "aaaaaaaa-0000-4000-8000-000000000001";
    let root = format!("{barn}//");
    let archive = format!("{barn}//archive");
    let turned_off = json!([
        {"condition":"disk-nearly-full","subject":root,"title":"Disk nearly full on barn"},
        {"condition":"disk-nearly-full","subject":archive,"title":"Disk nearly full on barn"},
        {"condition":"server-offline","subject":"press","title":null},
    ]);
    let disks = at(
        80,
        "settings-list",
        &json!({"current":{"alerts":[],"turnedOff":turned_off}}),
        json!({"area":"alerts"}),
    );
    for ending in [root.as_str(), &archive, "press"] {
        assert!(
            disks.lines().any(|line| line.ends_with(ending)),
            "{ending:?} missing from {disks}"
        );
    }
    assert!(alerts(json!([]), json!([])).contains("Nothing needs attention."));
    let github = list(
        "github",
        json!({"connections":[{"owner":"orchard","login":"kit"}],"ignored":[],"owners":[]}),
    );
    assert!(
        github.contains("GitHub for orchard") && github.contains("kit"),
        "{github}"
    );
    let providers = list(
        "sandboxes",
        json!({"providers":[{"provider":"boat","connected":true}],"before":null,"groups":[]}),
    );
    assert!(
        providers.contains("provider=boat") && !providers.contains("providers="),
        "{providers}"
    );
    let backups = list(
        "backups",
        json!({"settings":{"bucket":"fruit"},"encrypted":true}),
    );
    assert!(
        backups.contains("fruit") && backups.contains("run-now=true"),
        "{backups}"
    );
    let folder = list(
        "backups",
        json!({"settings":null,"mounted":{"drive":{"type":"nfs4"}}}),
    );
    assert!(
        folder.contains("nfs4")
            && folder.contains("run-folder=true")
            && !folder.contains("run-now=true")
            && !folder.contains("Automatic backups are off"),
        "{folder}"
    );
    let requests = list(
        "requests",
        json!([{"requestId":"r","action":"ChangeSettings","name":"Back up now","state":"BackupRequested","requestedAt":"2026-06-10T01:00:00Z"}]),
    );
    assert!(
        requests.contains("Backup requested")
            && !requests.contains("done")
            && !requests.contains("ChangeSettings"),
        "{requests}"
    );
}

#[test]
fn revoke_prompt_identifies_the_client_and_the_action() {
    let shown = settings::review(
        &plain(100),
        "clients",
        &json!({"current":{"clients":[{"id":"one","label":"Reports"}]}}),
        &json!({"clientId":"one"}),
        &json!({"action":"RevokeClient"}),
    );
    assert!(
        shown.contains("Revoke") && shown.contains("Reports"),
        "{shown}"
    );
}

#[test]
fn sandbox_readings_show_their_age_cost_and_stops_without_hiding_failures() {
    let answer = json!({"current":{"groups":[], "before":null, "providers":[
        {"provider":"boat","connected":true,"read":true,"failed":false,
        "reading":{"readAt":"2026-06-10T01:20:00.000Z","awake":[
            {"name":"greenhouse","createdBy":"Morgan Lee","vcpus":2,"memoryBytes":4294967296_u64,
            "usage":{"cpuShare":0.25,"memoryShare":0.5},"disk":{"share":0.2,"totalBytes":10000000000_u64},
            "awakeSince":"2026-06-10T01:00:00.000Z","stops":{"_tag":"OnlyWhenAsked"},"dollarsThisMonth":1.25},
            {"name":"orchard","stops":{"_tag":"At","time":"2026-06-10T03:30:00.000Z"}}
        ],"notAwake":[],"ended":[{"name":"sprout","endedAt":"2026-06-10T01:00:00.000Z","lifetime":{"ranSeconds":60}}]}},
        {"provider":"fly","connected":true,"read":true,"failed":true,"failure":"Fly.io asked the hub to wait.",
        "reading":{"readAt":"2026-06-10T01:00:00.000Z","awake":[],"notAwake":[
            {"name":"nursery","state":"asleep","dollarsThisMonth":0}],"ended":[]}},
        {"provider":"exeDev","connected":true,"read":false,"failed":true,"failure":"Could not reach exe.dev."}
    ]},"help":"Review this on the hub."});
    let shown = at(80, "settings-list", &answer, json!({"area":"sandboxes"}));
    let shown = shown.split_whitespace().collect::<Vec<_>>().join(" ");
    for detail in [
        "greenhouse",
        "Morgan Lee",
        "2 vCPUs",
        "4.0 GB RAM",
        "CPU 25%",
        "Memory 50%",
        "Disk 20%",
        "Up 20m",
        "No auto-stop",
        "$1.25",
        "Stops",
        "13:30",
        "sprout",
        "Ran 1m",
        "nursery",
        "asleep",
        "$0.00 estimated",
        "Fly.io asked the hub to wait.",
        "Last read",
        "Could not reach exe.dev.",
    ] {
        assert!(shown.contains(detail), "{detail:?} missing from {shown}");
    }
    assert!(!shown.contains("No sandboxes"), "{shown}");
}

#[test]
fn alerts_show_what_happened_since_when_and_where_to_fix_it() {
    let answer = json!({"alerts": [{
        "id": "8f0c", "condition": "disk-nearly-full", "level": "critical",
        "title": "Disk nearly full on barn", "detail": "apples is 95% full, 90 GB free",
        "link": "https://hub.example.test/fleet/barn", "machineId": "barn",
        "startedAt": "2026-06-10T01:00:00Z",
    }]});
    let shown = at(80, "alerts-list", &answer, json!({}));
    for detail in [
        "Disk nearly full on barn",
        "apples is 95% full, 90 GB free",
        "8f0c",
        "https://hub.example.test/fleet/barn",
    ] {
        assert!(shown.contains(detail), "{detail:?} missing from {shown}");
    }

    assert!(
        !shown.contains("dismissed") && !shown.contains("Past"),
        "{shown}"
    );

    let quiet = at(80, "alerts-list", &json!({"alerts": []}), json!({}));
    assert!(quiet.contains("Nothing needs attention."), "{quiet}");
}

#[test]
fn empty_alert_pages_describe_only_the_requested_alerts() {
    let shown = at(
        80,
        "alerts-list",
        &json!({"alerts":[],"past":[]}),
        json!({"conditions":["backup-failed"],"before":"id"}),
    );
    assert!(shown.contains("No active alerts match."), "{shown}");
    assert!(shown.contains("No older alerts match."), "{shown}");
}

#[test]
fn dismissed_and_past_alerts_say_so() {
    let mut dismissed = json!({
        "id": "a", "condition": "server-offline", "level": "warning",
        "title": "press is offline", "detail": "No contact with its agent",
        "link": "https://hub.example.test/fleet/press", "machineId": "press",
        "startedAt": "2026-06-10T01:00:00Z", "dismissed": true,
    });
    let active = json!({"alerts": [dismissed]});
    let shown = at(80, "alerts-list", &active, json!({}));
    assert!(shown.contains("dismissed"), "{shown}");

    dismissed["endedAt"] = json!("2026-06-10T03:00:00Z");
    let answer = json!({"alerts": [], "past": [dismissed]});
    let shown = at(80, "alerts-list", &answer, json!({"past": true}));
    for detail in [
        "Nothing needs attention.",
        "Past",
        "press is offline",
        "ended ",
    ] {
        assert!(shown.contains(detail), "{detail:?} missing from {shown}");
    }
}

#[test]
fn a_disk_is_nearly_full_only_when_little_is_free_or_almost_none_is_left() {
    let nearly_full = |total: f64, free: f64| {
        let answer = json!({"machines": [{
            "label": "barn", "connection": {"_tag": "Online"},
            "usage": {"disks": [{"name": "/", "totalBytes": total, "freeBytes": free}]}
        }]});
        at(120, "machines-list", &answer, json!({})).contains("nearly full")
    };
    assert!(nearly_full(500e9, 50e9));
    assert!(!nearly_full(500e9, 60e9));
    assert!(!nearly_full(4e12, 200e9));
    assert!(nearly_full(4e12, 99e9));
    assert!(nearly_full(20e12, 600e9));
}

#[test]
fn limits_end_with_the_latest_resets_across_providers() {
    let reset = |kind: &str, last_read_at: &str, noticed_at: &str, due_at: Value| {
        json!({
            "kind": kind, "dueAt": due_at, "lastReadAt": last_read_at,
            "noticedAt": noticed_at,
            "limits": [
                {"name": "Week", "minutes": 10080, "usedPercent": 63},
                {"name": "Week, Fable", "minutes": 10080, "usedPercent": 88.4},
            ],
        })
    };
    let account = |tool: &str, resets: Value| {
        json!({
            "tool": tool, "plan": "Max", "ageSeconds": 1, "accountNumber": 1,
            "readAt": "2026-06-10T01:00:00Z", "pastResets": resets,
            "windows": [{"name": "Week", "usedPercent": 5, "resetsAt": null, "runsOutAt": null}],
        })
    };
    let due = json!("2026-06-10T06:00:00Z");
    let answer = json!({"accounts": [
        account("codex", json!([
            reset("early", "2026-06-07T02:00:00Z", "2026-06-07T03:00:00Z", due.clone()),
            reset("saved", "2026-06-06T02:00:00Z", "2026-06-06T03:00:00Z", due.clone()),
            reset("saved", "2026-06-01T02:00:00Z", "2026-06-01T03:00:00Z", due),
        ])),
        account("claude-code", json!([
            reset(
                "early", "2026-06-08T02:00:00Z", "2026-06-08T03:00:00Z",
                json!("2026-06-08T05:00:00Z"),
            ),
            reset(
                "scheduled", "2026-06-04T03:00:00Z", "2026-06-06T09:00:00Z",
                json!("2026-06-05T03:00:00Z"),
            ),
            reset(
                "early", "2026-06-02T03:00:00Z", "2026-06-05T03:00:00Z",
                json!("2026-06-06T03:00:00Z"),
            ),
        ])),
    ]});
    let shown = at(100, "limits-show", &answer, json!({}));
    let (limits, resets) = shown.split_once("Recent resets").expect("a resets section");
    assert!(
        limits.contains("Codex") && limits.contains("Claude"),
        "{shown}"
    );
    assert!(!limits.contains("early"), "{shown}");
    let rows: Vec<Vec<&str>> = resets
        .lines()
        .filter(|line| line.contains("used"))
        .map(|line| {
            line.split("  ")
                .map(str::trim)
                .filter(|part| !part.is_empty())
                .collect()
        })
        .collect();
    let used = "Week 63% · Week, Fable 88% used";
    assert_eq!(
        rows,
        [
            vec!["Claude", "8 Jun", used, "early"],
            vec!["Codex", "7 Jun", used, "3 days early"],
            vec!["Claude", "5 Jun", used],
            vec!["Codex", "6 Jun", used, "saved reset used"],
            vec!["Claude", "2 Jun to 5 Jun", used, "early"],
        ],
        "{shown}"
    );
    assert!(shown.contains("Add --json for older resets."), "{shown}");
    for line in at(60, "limits-show", &answer, json!({})).lines() {
        assert!(width(line) <= 60, "{line}");
    }
}

#[test]
fn limits_number_accounts_of_the_same_provider() {
    let account = |tool: &str, resets: Value| json!({"tool": tool, "plan": "Max", "windows": [], "pastResets": resets});
    let reset = json!([{
        "kind": "saved", "dueAt": null, "lastReadAt": "2026-06-07T02:00:00Z",
        "noticedAt": "2026-06-07T03:00:00Z", "limits": [{"name": "Week", "usedPercent": 63}],
    }]);
    let answer = json!({"accounts": [
        account("codex", json!([])),
        account("claude-code", json!([])),
        account("claude-code", reset),
    ]});
    let shown = at(100, "limits-show", &answer, json!({}));
    for line in [
        "Codex  Max",
        "Claude 1  Max",
        "Claude 2  Max",
        "  Claude 2  7 Jun",
    ] {
        assert!(
            shown.lines().any(|shown| shown.starts_with(line)),
            "{shown}"
        );
    }
}

#[test]
fn limits_leave_out_recent_resets_when_there_are_none() {
    let answer = json!({"accounts": [{
        "tool": "codex", "plan": "Pro", "windows": [], "pastResets": [],
    }]});
    let shown = at(100, "limits-show", &answer, json!({}));
    assert!(!shown.contains("resets"), "{shown}");
}

#[test]
fn a_transferred_repo_explains_missing_pull_requests_even_on_an_empty_page() {
    let answer = json!({
        "total":0, "connected":true, "failed":false, "rows":[], "transferred":["orchard/pump"]
    });
    let shown = at(120, "repos-pulls", &answer, json!({}));
    assert!(shown.contains("orchard/pump changed owners"), "{shown}");
    assert!(shown.contains("git remote set-url origin"), "{shown}");
    assert!(
        shown.contains("After FleetFrog rescans, use Edit repo in each linked project"),
        "{shown}"
    );
    assert!(shown.contains("No open pull requests to show"), "{shown}");
    let mut several = answer;
    several["transferred"] = json!(["orchard/pump", "orchard/well"]);
    let shown = at(120, "repos-pulls", &several, json!({}));
    assert!(shown.contains("orchard/pump, orchard/well"), "{shown}");
    assert_eq!(shown.matches("git remote set-url origin").count(), 1);
}

#[test]
fn pull_requests_distinguish_actions_from_all_checks_and_explain_access_once() {
    let rows = ["passed", "failed", "needs-access", "needs-access"].map(|actions| json!({
        "number":42,"title":"Fix pump","label":"orchard/pump","url":"https://github.com/orchard/pump/pull/42",
        "section":"opened","draft":false,"actions":actions,"copies":[]
    }));
    let answer = json!({"total":4, "connected":true, "failed":false, "rows":rows});
    let shown = at(80, "repos-pulls", &answer, json!({}));
    assert!(
        shown.contains("Actions passed") && shown.contains("Actions failed"),
        "{shown}"
    );
    assert!(!shown.contains("checks passed"), "{shown}");
    assert_eq!(
        shown.matches("Give the orchard token").count(),
        1,
        "{shown}"
    );
}

#[test]
fn pull_requests_show_merge_status_size_and_the_last_visible_session() {
    let session = "8a72b4e2-5409-8624-ace2-d80629dc22c7";
    let answer = json!({
        "total":1, "connected":true, "failed":false,
        "rows":[{"number":42,"title":"Fix pump","label":"orchard/pump","url":"https://github.com/orchard/pump/pull/42",
        "section":"opened","draft":false,"status":"ready","checks":"SUCCESS","additions":25,"deletions":8,
        "comments":7,"reviewers":{"approved":["bee","fern"],"changesRequested":[],"awaitingReview":["orchard/api"],"partial":true},
        "copies":[{"name":"Alex's MacBook Pro","matches":false,"lastSession":{"session":session,"title":"Repair valve"}}]}]
    });
    let shown = at(120, "repos-pulls", &answer, json!({}));
    for part in [
        "ready to merge",
        "7 comments",
        "Partial reviewer list",
        "2 approved",
        "@bee, @fern",
        "1 awaiting review",
        "@orchard/api",
        "+25 −8",
        "checks passed",
        "Alex's MacBook Pro",
        "local commit differs",
        "Repair valve",
        session,
    ] {
        assert!(shown.contains(part), "{shown}");
    }
    let narrow = at(80, "repos-pulls", &answer, json!({}));
    assert!(
        narrow.contains("Alex's MacBook Pro · local commit differs"),
        "{narrow}"
    );
    assert!(
        narrow.lines().any(|line| line.trim() == session),
        "{narrow}"
    );
}

#[test]
fn pull_requests_wrap_reviewers_and_keep_the_sort_value_at_eighty_columns() {
    let answer = json!({
        "total":1, "connected":true, "failed":false,
        "rows":[{"number":42,"title":"Fix pump","label":"orchard/pump","url":"https://github.com/orchard/pump/pull/42",
        "section":"opened","draft":false,"status":"ready","checks":"SUCCESS","additions":250,"deletions":80,
        "author":"greenhouse-maintainer","comments":79,"branch":"feature/review-watering-schedule",
        "updatedAt":"2026-06-10T01:00:00Z","createdAt":"2026-06-09T02:00:00Z",
        "reviewers":{"approved":[],"changesRequested":[],"awaitingReview":[
            "orchard/watering-maintainers","orchard/greenhouse-operators","orchard/irrigation-engineers"
        ],"partial":false},"copies":[]}]
    });
    for input in [
        json!({}),
        json!({"sort":"opened"}),
        json!({"sort":"branch"}),
    ] {
        let shown = at(80, "repos-pulls", &answer, input);
        for part in [
            "3 awaiting review",
            "@orchard/watering-maintainers",
            "@orchard/greenhouse-operators",
            "@orchard/irrigation-engineers",
            "updated 1h ago",
            "opened 1d ago",
            "feature/review-watering-schedule",
        ] {
            assert!(shown.contains(part), "{shown}");
        }
        assert!(shown.lines().all(|line| width(line) <= 80), "{shown}");
    }
}

#[test]
fn library_details_show_the_start_page_for_the_requested_version() {
    let mut details = json!({"id":"site","name":"Garden","version":1,"latestVersion":2,
        "link":"https://example.test/library/site","startPage":"pages/map.html"});
    let show = |value: &Value| {
        at(
            80,
            "library-show",
            value,
            json!({"version":1,"only":"details"}),
        )
    };
    let shown = show(&details);
    assert!(shown.contains("Opens pages/map.html"), "{shown}");
    details["startPage"] = Value::Null;
    let missing = show(&details);
    assert!(
        missing.contains("The start page is unavailable."),
        "{missing}"
    );
    assert!(!missing.contains("Opens "), "{missing}");
}

#[test]
fn library_trash_shows_which_version_to_restore_and_when_it_expires() {
    let listing = json!({"items":[{"item":"item-id","title":"Notes","version":2,"size":84,"erasedAfter":"2026-06-10T01:00:00Z"}]});
    let shown = at(60, "library-trashed", &listing, json!({}));
    for label in ["Notes", "item-id", "version 2", "Leaves the Trash after"] {
        assert!(shown.contains(label), "{shown}");
    }
    let receipt = at(
        80,
        "library-trash",
        &listing["items"][0],
        json!({"item":"Notes"}),
    );
    assert!(
        receipt.contains("fleetfrog library restore item-id --version 2"),
        "{receipt}"
    );
    let usage = at(
        60,
        "library-storage",
        &json!({"used":84,"storageAllowanceBytes":null,"missing":[{"item":"item-id","title":"Notes","version":2,"paths":["plan.txt"]}]}),
        json!({}),
    );
    for label in ["Unlimited", "Notes", "item-id", "version 2", "plan.txt"] {
        assert!(usage.contains(label), "{usage}");
    }
}

#[test]
fn erasing_from_the_library_trash_shows_the_count_and_suggests_an_eligible_version() {
    let mut answer = json!({"current":{"title":"Notes","item":"i-1","versions":[],"versionCount":2,"trashedAt":"2026-06-01T00:00:00Z"}});
    let shown = at(
        120,
        "actions-list",
        &answer,
        json!({"area":"library-item","target":"i-1"}),
    );
    assert!(
        shown.contains("Notes, 2 versions") && !shown.contains("library archive"),
        "{shown}"
    );
    let question = settings::review(
        &plain(240),
        "library-item",
        &answer,
        &json!({"item":"i-1"}),
        &Value::Null,
    );
    assert!(
        question.contains("2 versions") && question.contains("Trash"),
        "{question}"
    );
    answer["current"] = json!({"title":"Notes","item":"i-1","versionCount":2,"versions":[{"version":2,"file":"current.md"}],"trashedVersions":[{"version":1,"trashedAt":"2026-06-01T00:00:00Z"}]});
    let shown = at(
        120,
        "actions-list",
        &answer,
        json!({"area":"library-version","target":"i-1"}),
    );
    assert!(
        shown.contains("2 versions, 1 in the Trash")
            && shown.contains("version=1")
            && !shown.contains("version=2"),
        "{shown}"
    );
    let question = settings::review(
        &plain(240),
        "library-version",
        &answer,
        &json!({"item":"i-1","version":1}),
        &Value::Null,
    );
    assert!(
        question.contains("in the Trash") && !question.contains("skips"),
        "{question}"
    );
}

#[test]
fn library_receipts_describe_the_current_state_without_restarting_retention() {
    let receipt = at(
        120,
        "library-trash",
        &json!({"item":"i-1","version":null}),
        json!({"item":"Notes"}),
    );
    assert!(!receipt.contains("30 days"), "{receipt}");
    let restored = at(
        120,
        "library-restore",
        &json!({"item":"i-1","status":"OutOfTrash","link":"https://example.test/library/i-1"}),
        json!({"item":"Notes","trash":true}),
    );
    assert!(restored.contains("out of the Trash"), "{restored}");
    let totals = at(
        120,
        "library-storage",
        &json!({"used":1, "free":12, "missing":[], "unavailable":null}),
        json!({"all":true,"missing":true}),
    );
    assert!(
        totals.contains("All Libraries") && totals.contains("in your Library"),
        "{totals}"
    );
    let unavailable = at(
        120,
        "library-storage",
        &json!({"used":1,"unavailable":"NotFound","missing":[]}),
        json!({}),
    );
    assert!(
        unavailable.contains("unavailable") && !unavailable.contains("No missing"),
        "{unavailable}"
    );
}

#[test]
fn actions_shows_runner_minutes_and_both_prices_even_when_fully_discounted() {
    let totals = json!({"minutes": 100, "grossAmount": 0.8, "discountAmount": 0.8, "netAmount": 0});
    let mut answer = totals.clone();
    answer["from"] = json!("2026-06-01");
    answer["to"] = json!("2026-06-01");
    answer["partial"] = json!(true);
    let mut runner = totals.clone();
    runner["sku"] = json!("Actions Linux");
    let mut repo = totals.clone();
    repo["repository"] = json!("orchard/pump");
    repo["runners"] = json!([runner]);
    answer["repositories"] = json!([repo]);
    let mut day = totals;
    day["day"] = answer["from"].clone();
    answer["days"] = json!([day]);
    let text = at(80, "usage-actions", &answer, json!({}));
    for part in [
        "orchard/pump",
        "Actions Linux",
        "100",
        "$0.80",
        "$0.00",
        "BEFORE DISCOUNTS",
        "DISCOUNTS",
        "COST",
        "DAY",
        "missing",
    ] {
        assert!(text.contains(part), "{text}");
    }
}

#[test]
fn container_updates_name_the_manager() {
    let result = json!({
        "machines":[{"machineId":"m","name":"nas","status":"Ready"}],
        "items":[{"machineId":"m","name":"web","id":"c","status":"running",
            "container":{"update":{"status":"available","checkedAt":"2026-06-10T01:00:00Z","managedBy":"Watchtower"}}}]
    });
    let shown = at(120, "containers-list", &result, json!({}));
    assert!(shown.contains("Update available"));
    assert!(shown.contains("Managed by Watchtower"));
}

#[test]
fn a_session_takes_precedence_over_the_app_a_client_reports() {
    let mut answer = json!({
        "item":"item","version":1,"link":"https://example.test/library/item",
        "reportedOrigin":{"app":"Executor","machineName":"Workshop"}
    });
    let show = |value: &Value| at(100, "library-show", value, json!({}));
    assert!(show(&answer).contains("Executor on Workshop"));
    answer["source"] = json!({"tool":"codex","title":"Plan"});
    let shown = show(&answer);
    assert!(shown.contains("Codex session"));
    assert!(!shown.contains("Executor"));
}

#[test]
fn a_closed_problem_shows_the_reporter_and_the_session_that_fixed_it() {
    let answer = json!({"problems":[{
        "title":"No drawing","reports":1,"status":"fixed",
        "reportedOrigin":{"app":"Executor","machineName":"Workshop"},
        "closing":{"source":{"tool":"codex"},"reportedOrigin":{"app":"Other"}}
    }],"more":0});
    let shown = at(120, "problems-list", &answer, json!({"project":"Drawings"}));
    assert!(shown.contains("Executor on Workshop"), "{shown}");
    assert!(shown.contains("Closed by Codex"), "{shown}");
    assert!(!shown.contains("Other"));
}

#[test]
fn an_earlier_report_does_not_name_the_latest_reporter() {
    let answer = json!({"problems":[{
        "title":"No drawing","reports":2,"status":"open",
        "reportedOrigin":{"app":"Executor","machineName":"Workshop"},
        "source":{"tool":"codex","earlierReport":true}
    }],"more":0});
    let shown = at(120, "problems-list", &answer, json!({"project":"Drawings"}));
    assert!(shown.contains("Executor on Workshop"), "{shown}");
    assert!(!shown.contains("Codex"));
}

#[test]
fn shows_docker_image_usage_separately_from_individual_sizes() {
    let result = json!({
        "machines":[{"machineId":"m","name":"studio","status":"Ready","imageBytes":120000000}],
        "items":[{"machineId":"m","name":"web","id":"c","status":"reserved","size":80000000}]
    });
    let shown = at(120, "containers-list", &result, json!({}));
    assert!(shown.contains("120 MB across all images"), "{shown}");
    assert!(shown.contains("80 MB"));
    assert!(shown.contains("reserved"));
}

#[test]
fn library_undo_offers_a_preview_for_the_suggested_destination() {
    let screen = plain(100);
    let mut page = Page::new(&screen);
    library::refusal(
        &mut page,
        &json!({"reason":"InAnotherProject", "entries":[{
            "id":"file-1","name":"Beds.md","project":"Orchard",
            "to":{"folder":"folder-2","path":["Orchard","Planting"]}
        }]}),
    );
    let shown = page.finish();
    assert!(shown.contains("Beds.md → Orchard / Planting"), "{shown}");
    assert!(
        shown.contains("Preview a move for an active item"),
        "{shown}"
    );
    assert!(shown.contains("organize --preview --steps"), "{shown}");
    assert!(shown.contains(r#""id":"file-1""#), "{shown}");
    assert!(shown.contains(r#""in":"folder-2""#), "{shown}");
}

#[test]
fn library_undo_names_every_affected_item_even_after_an_id_is_gone() {
    for reason in ["DeletedSince", "ChangedSince"] {
        let screen = plain(80);
        let mut page = Page::new(&screen);
        library::refusal(
            &mut page,
            &json!({"reason":reason, "entries":[
                {"id":null,"name":"Seed catalogue"},
                {"id":"file-2","name":"Planting dates.md"}
            ]}),
        );
        let shown = page.finish();
        assert!(shown.contains("Seed catalogue"), "{shown}");
        assert!(shown.contains("Planting dates.md"), "{shown}");
        assert!(shown.contains("file-2"), "{shown}");
    }
}

#[test]
fn library_preview_shows_the_folder_and_access_without_printing_client_ids() {
    let answer = json!({
        "change":"move-1","preview":true,
        "results":[{"id":"f","name":"Notes","path":["Garden"],"files":2,
                    "newReaders":[{"client":"private-id","label":null}]}]
    });
    let shown = at(80, "library-organize", &answer, json!({}));
    for text in [
        "Nothing changed",
        "Garden / Notes",
        "2 files",
        "One more client",
    ] {
        assert!(shown.contains(text), "{shown}");
    }
    assert!(!shown.contains("private-id"));
}

#[test]
fn library_comments_distinguish_reported_authors_from_session_evidence() {
    let answer = json!({"comments":[{"id":"note","text":"Check the gate",
        "by":{"reportedOrigin":{"app":"Garden","model":"Finch"}}}]});
    let shown = at(80, "library-show", &answer, json!({"only":"comments"}));
    for text in ["Check the gate", "Garden", "Finch", "Unconfirmed"] {
        assert!(shown.contains(text), "{shown}");
    }
}

#[test]
fn an_inspection_names_the_clones_that_would_break() {
    let shown = |clones: Value| {
        let current = json!({"machineId": "m", "name": "barn", "path": "/home/kit/orchard",
            "state": "Checked", "nothingUnique": true, "sizeBytes": 1000,
            "remote": {"_tag": "Fetched"}, "changedFiles": 0, "untrackedFiles": 0, "ignored": 0,
            "caches": {"total": 0, "bytes": 0}, "deletionProblem": null,
            "borrowingClones": clones});
        at(
            200,
            "actions-run",
            &json!({"inspectionId": "i", "current": current}),
            json!({"area": "inspect"}),
        )
    };

    let one = shown(json!({"items": ["/home/kit/shed"], "total": 1}));
    assert!(
        one.contains("Another clone borrows Git history from this copy, and breaks if you move or delete it: /home/kit/shed\n"),
        "{one}"
    );

    let many = shown(json!({"items": ["/a", "/b", "/c", "/d", "/e", "/f"], "total": 8}));
    assert!(
        many.contains("Each of 8 other clones borrows Git history from this copy, and breaks if you move or delete it: /a, /b, /c, /d, /e and 3 more\n"),
        "{many}"
    );
}

#[test]
fn skills_are_listed_read_and_changed() {
    let checksum = "a".repeat(64);
    let item = |name: &str, state: &str| {
        json!({"name": name, "description": format!("How to {name}."), "state": state,
            "checksum": checksum, "files": 2})
    };
    let listed = at(
        80,
        "skills-show",
        &json!({"published": {"version": 3, "publishedAt": "2026-06-10T01:00:00Z"},
            "draftChanges": 1, "link": "https://hub.example/skills",
            "items": [item("graft", "published"), item("prune", "edited in the draft")]}),
        json!({}),
    );
    for detail in [
        "Version 3 · 1 change in the draft",
        "graft",
        "Edited in the draft",
        "How to prune.",
        "fleetfrog skills show <name>",
    ] {
        assert!(listed.contains(detail), "{detail:?} missing from {listed}");
    }
    let empty = at(
        80,
        "skills-show",
        &json!({"published": null, "draftChanges": 0, "items": []}),
        json!({}),
    );
    assert!(empty.contains("Nothing is published yet"), "{empty}");
    assert!(
        empty.contains("No skills or instruction files yet."),
        "{empty}"
    );
    let one = |content: Value, reason: Value| {
        let mut answer = item("prune", "edited in the draft");
        answer["editedBy"] = json!("Workshop");
        answer["files"] = json!([
            {"path": "SKILL.md", "size": 120},
            {"path": "scripts/cut.sh", "size": 40, "executable": true},
        ]);
        answer["path"] = json!("SKILL.md");
        answer["content"] = content;
        answer["reason"] = reason;
        at(80, "skills-show", &answer, json!({"name": "prune"}))
    };
    let read = one(
        json!({"text": "# prune\n\nCut above the bud.\n", "next": 40000}),
        Value::Null,
    );
    for detail in [
        "Edited in the draft · edited by Workshop",
        checksum.as_str(),
        "scripts/cut.sh",
        "Executable",
        "Cut above the bud.",
        "--offset 40000",
        "fleetfrog skills show prune --path scripts/cut.sh",
    ] {
        assert!(read.contains(detail), "{detail:?} missing from {read}");
    }
    assert!(one(Value::Null, json!("NotText")).contains("This file isn't text."));
    assert!(one(Value::Null, json!("TooLarge")).contains("too large to show here"));
    let changed = |command: &str, input: Value| {
        at(
            80,
            command,
            &json!({"name": "prune", "checksum": checksum, "link": "https://hub.example/skills/draft"}),
            input,
        )
    };
    let written = changed("skills-write", json!({"name": "prune", "path": "notes.md"}));
    assert!(
        written.contains("Saved notes.md in prune to the draft."),
        "{written}"
    );
    assert!(written.contains(&checksum) && written.contains("fleetfrog skills publish"));
    let narrow = at(
        40,
        "skills-write",
        &json!({"name": "prune", "checksum": checksum}),
        json!({"name": "prune", "path": "notes.md"}),
    );
    assert!(narrow.contains(&checksum), "{narrow}");
    assert!(
        changed("skills-remove", json!({"name": "prune"})).contains("Removed prune in the draft.")
    );
    assert!(
        changed("skills-discard", json!({"name": "prune"}))
            .contains("Discarded the draft's change to prune.")
    );
}
