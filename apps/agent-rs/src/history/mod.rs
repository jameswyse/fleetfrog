mod claude;
mod codex;
mod content;
mod preview;
mod upload;

use crate::{
    config::{AgentConfig, load_policy},
    hub::rpc::HubClient,
    paths,
    protocol::{HistorySource, HistoryTool},
};
use preview::{Preview, preview};
use std::io::{self, IsTerminal, Write};
use std::path::PathBuf;

pub enum Operation {
    Preview,
    Import,
}

async fn request(
    client: &HubClient,
    tag: &str,
    payload: serde_json::Value,
) -> Option<serde_json::Value> {
    tokio::time::timeout(
        std::time::Duration::from_secs(45),
        client.call(tag, Some(payload)),
    )
    .await
    .ok()?
    .ok()
}

pub async fn run(
    config: &AgentConfig,
    source: &str,
    operation: Operation,
) -> Result<(), &'static str> {
    const UNAVAILABLE: &str =
        "Cannot read the history source. Check the source ID, machine pairing and approval.";
    const CHANGED: &str = "The source changed. Run the import again to review the new preview.";
    load_policy().map_err(|_| "Repair the agent policy before importing history.")?;
    let client = HubClient::connect(config)
        .await
        .map_err(|_| UNAVAILABLE)?
        .with_new_trace();
    let result = async {
        let read_source = async || {
            let reply = request(
                &client,
                "HistorySource",
                serde_json::json!({"source":source,"version":3}),
            )
            .await
            .ok_or(UNAVAILABLE)?;
            let source = serde_json::from_value::<HistorySource>(reply).map_err(|_| UNAVAILABLE)?;
            tokio::task::spawn_blocking(move || resolve_conflicts(source))
                .await
                .map_err(|_| UNAVAILABLE)?
                .map_err(|_| "Cannot check the project folders. Check for broken links and unreadable paths.")
        };
        let target = read_source().await?;
        let url = config.agent_url.clone();
        let (target, approved) = tokio::task::spawn_blocking(move || {
            let approved = review(url, &target, operation)?;
            Ok::<_, &'static str>((target, approved))
        })
        .await
        .map_err(|_| "Cannot preview history. Check the local session files.")??;
        if let Some((home, preview)) = approved {
            let current = read_source().await?;
            if current != target {
                return Err(CHANGED);
            }
            let confirmed = tokio::task::spawn_blocking(move || preview.recheck(&home, &current))
                .await
                .map_err(|_| UNAVAILABLE)?
                .ok_or(CHANGED)?;
            if read_source().await? != target {
                return Err(CHANGED);
            }
            upload::run(&client, source, confirmed).await?;
        }
        Ok(())
    }
    .await;
    client.close().await;
    result
}

fn resolve_conflicts(mut source: HistorySource) -> io::Result<HistorySource> {
    let folder = paths::resolve_existing(&source.folder)?;
    let mut conflicts = Vec::new();
    for path in source.conflicts {
        let resolved = paths::resolve_existing(&path)?;
        if paths::is_within(&path, &source.folder) {
            conflicts.push(path);
        }
        if paths::is_within(&resolved, &folder) {
            conflicts.push(resolved);
        }
    }
    conflicts.sort();
    conflicts.dedup();
    source.conflicts = conflicts;
    Ok(source)
}

fn review(
    url: String,
    target: &HistorySource,
    operation: Operation,
) -> Result<Option<(PathBuf, Preview)>, &'static str> {
    let (tool, variable, default) = match target.tool {
        HistoryTool::Codex => ("Codex", "CODEX_HOME", ".codex"),
        HistoryTool::ClaudeCode => ("Claude Code", "CLAUDE_CONFIG_DIR", ".claude"),
    };
    let home = std::env::var_os(variable)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(paths::home()).join(default));
    println!(
        "{tool} history at {home:?}\nHub {:?}\nAccount {:?} ({:?})\nProject {:?}\nFolder {:?}",
        url, target.account, target.owner, target.project, target.folder
    );
    for folder in &target.conflicts {
        println!("Excluded folder {folder:?}");
    }
    if target.tool == HistoryTool::ClaudeCode {
        println!(
            "Sessions with subagents at the final check stay on this machine. If a subagent starts later, the hub keeps the history you confirmed. Thinking blocks and attachments are omitted."
        );
    }
    let preview = preview(&home, target);
    for (name, archived) in [("Active", false), ("Archived", true)] {
        if archived && target.tool == HistoryTool::ClaudeCode {
            continue;
        }
        let matches = preview
            .sessions
            .values()
            .filter(|item| item.archived == archived);
        let count = matches.clone().count();
        let bytes: u64 = matches.map(|item| item.bytes).sum();
        println!("{name} sessions: {count}, {bytes} uncompressed bytes");
    }
    println!(
        "Duplicate copies: {}. Ambiguous or unreadable items held locally: {}. Unfinished lines skipped: {}.",
        preview.duplicates, preview.held, preview.incomplete
    );
    println!("No history uploaded.");
    if matches!(operation, Operation::Preview) || preview.sessions.is_empty() {
        return Ok(None);
    }
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        return Err("Run the import in a terminal to review and confirm the upload.");
    }
    println!(
        "Messages and tool output can contain secrets even after filtering. Clients with history access can read these sessions. This imports the previewed history once. Future collection stays off."
    );
    print!("Type import to upload all matches: ");
    let mut answer = String::new();
    io::stdout()
        .flush()
        .and_then(|_| io::stdin().read_line(&mut answer))
        .map_err(|_| "Cannot read confirmation. Run the import again in a terminal.")?;
    Ok((answer.trim() == "import").then_some((home, preview)))
}

#[cfg(test)]
mod tests {
    use super::{codex::Transcript, preview::preview};
    use crate::protocol::HistorySource;
    use crate::test_support::Sandbox;
    use std::fs;
    use std::io::Write;
    use std::os::unix::fs::symlink;
    use std::path::Path;

    const FIXTURE: &str = include_str!("../../tests/fixtures/codex.jsonl");

    const CLAUDE: &str = include_str!("../../tests/fixtures/claude-code.jsonl");
    const CLAUDE_ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

    #[test]
    fn a_mixed_claude_transcript_cannot_extend_an_approved_prefix() {
        let dir = Sandbox::new();
        for path in ["projects/fruit", "orchard/api", "orchard/shared", "outside"] {
            fs::create_dir_all(dir.path(path)).unwrap();
        }
        symlink("../shared", dir.path("orchard/api/alias")).unwrap();
        let target = HistorySource {
            tool: crate::protocol::HistoryTool::ClaudeCode,
            folder: dir.path("orchard"),
            conflicts: vec![dir.path("orchard/shared")],
            ..source()
        };
        let file = dir.path(&format!("projects/fruit/{CLAUDE_ID}.jsonl"));
        let api = dir.path("orchard/api");
        let original = CLAUDE.replace("/orchard/api", &api);
        let home = dir.path("");
        let scan = || preview(Path::new(&home), &target);
        let call = |name: &str, input: serde_json::Value| {
            serde_json::json!({
                "type":"assistant","sessionId":CLAUDE_ID,"cwd":api,
                "message":{"role":"assistant","content":[{"type":"tool_use","name":name,"input":input,"id":"tool_b"}]}
            })
        };
        let extra = [
            serde_json::json!({"type":"relocated","relocatedCwd":dir.path("outside")}),
            serde_json::json!({"type":"system","cwd":"relative"}),
            serde_json::json!({"type":"system","cwd":dir.path("orchard/shared")}),
            serde_json::json!({"type":"assistant","cwd":api, "sessionId":"other"}),
            serde_json::json!({"type":"user","cwd":api,"sessionId":CLAUDE_ID,"isSidechain":true}),
            serde_json::json!({"type":"system","agentId":"child"}),
            serde_json::json!({"type":"progress","data":{"type":"agent_progress"}}),
            serde_json::json!({"type":"user","cwd":api,"sessionId":CLAUDE_ID,"forkedFrom":{"sessionId":"other"}}),
            call("Bash", serde_json::json!({"workdir":"alias"})),
            call(
                "Read",
                serde_json::json!({"file_path":dir.path("outside/fruit.txt")}),
            ),
            call("Edit", serde_json::json!({"file_path":"alias/fruit.txt"})),
            call("Glob", serde_json::json!({"path":"~/other"})),
            call("Bash", serde_json::json!({"cwd":"../shared"})),
            call("Agent", serde_json::json!({})),
            call("Task", serde_json::json!({})),
        ];
        let mut accepted = Vec::new();
        for row in extra {
            for newline in ["", "\n"] {
                fs::write(&file, &original).unwrap();
                let approval = scan();
                assert_eq!(approval.sessions.len(), 1);
                fs::write(&file, format!("{original}{row}{newline}")).unwrap();
                if scan().held != 1 || approval.recheck(Path::new(&home), &target).is_some() {
                    accepted.push(row.clone());
                    break;
                }
            }
        }
        assert!(accepted.is_empty(), "{accepted:?}");
    }

    #[test]
    fn a_claude_session_that_enters_the_folder_is_held_but_unrelated_work_is_skipped() {
        let dir = Sandbox::new();
        fs::create_dir_all(dir.path("projects/fruit")).unwrap();
        let home = dir.path("");
        let target = HistorySource {
            tool: crate::protocol::HistoryTool::ClaudeCode,
            ..source()
        };
        let file = dir.path(&format!("projects/fruit/{CLAUDE_ID}.jsonl"));
        let other = CLAUDE.replace("/orchard/api", "/elsewhere");
        for (destination, held) in [("/orchard/api", 1), ("/unrelated", 0)] {
            let moved = serde_json::json!({"type":"relocated","relocatedCwd":destination});
            fs::write(&file, format!("{other}{moved}\n")).unwrap();
            let report = preview(Path::new(&home), &target);
            assert!(report.sessions.is_empty());
            assert_eq!(report.held, held);
        }
        for first in ["system", "user"] {
            let row = serde_json::json!({"type":first, "cwd":"/elsewhere", "sessionId":CLAUDE_ID});
            for (body, held) in [(&other[..], 0), (CLAUDE, 1)] {
                fs::write(&file, format!("{row}\n{body}")).unwrap();
                let report = preview(Path::new(&home), &target);
                assert!(report.sessions.is_empty());
                assert_eq!(report.held, held);
            }
        }
    }

    #[test]
    fn a_claude_session_with_nested_agent_work_stays_local() {
        let dir = Sandbox::new();
        let home = dir.path("");
        let source = HistorySource {
            tool: crate::protocol::HistoryTool::ClaudeCode,
            ..source()
        };
        let path = format!("projects/fruit/{CLAUDE_ID}/subagents/workflows/run");
        fs::create_dir_all(dir.path(&path)).unwrap();
        fs::write(dir.path(&format!("{path}/{CLAUDE_ID}.jsonl")), CLAUDE).unwrap();
        let file = dir.path(&format!("projects/fruit/{CLAUDE_ID}.jsonl"));
        fs::write(&file, CLAUDE).unwrap();
        let check = || {
            let report = preview(Path::new(&home), &source);
            assert!(report.sessions.is_empty());
            assert_eq!(report.held, 1);
        };
        check();
        fs::create_dir_all(dir.path("projects/moved")).unwrap();
        fs::rename(file, dir.path(&format!("projects/moved/{CLAUDE_ID}.jsonl"))).unwrap();
        check();

        let other = HistorySource {
            folder: dir.path("elsewhere"),
            ..source
        };
        let report = preview(Path::new(&home), &other);
        assert!(report.sessions.is_empty());
        assert_eq!(report.held, 0);
    }

    fn source() -> HistorySource {
        HistorySource {
            tool: crate::protocol::HistoryTool::Codex,
            owner: "owner".into(),
            account: "owner@example.test".into(),
            project: "project".into(),
            folder: "/orchard".into(),
            conflicts: vec!["/orchard/shared".into()],
        }
    }

    #[test]
    fn checks_conflicting_folders_for_sessions_turns_and_tool_calls() {
        let dir = Sandbox::new();
        fs::create_dir(dir.path("sessions")).unwrap();
        for (name, body) in [
            (
                "session",
                FIXTURE.replace("/orchard/api", "/orchard/shared/"),
            ),
            (
                "turn",
                FIXTURE.replace("/orchard/api\",\"model", "/orchard/shared/\",\"model"),
            ),
            (
                "tool",
                FIXTURE.replace(r#"\"cmd\""#, r#"\"workdir\":\"../shared/\",\"cmd\""#),
            ),
        ] {
            fs::write(dir.path("sessions/log.jsonl"), body).unwrap();
            let report = preview(Path::new(&dir.path("")), &source());
            assert_eq!(report.held, 1, "{name}");
            assert!(report.sessions.is_empty());
        }
    }

    #[test]
    fn preview_holds_working_folders_that_resolve_outside_the_approval() {
        let dir = Sandbox::new();
        for folder in ["sessions", "orchard/api", "orchard/shared/sub", "other"] {
            fs::create_dir_all(dir.path(folder)).unwrap();
        }
        symlink("../shared", dir.path("orchard/api/alias")).unwrap();
        symlink("../shared/gone", dir.path("orchard/api/dangling")).unwrap();
        symlink("../../other", dir.path("orchard/api/outside")).unwrap();
        let target = HistorySource {
            folder: dir.path("orchard"),
            conflicts: vec![dir.path("orchard/shared")],
            ..source()
        };
        let fixture = FIXTURE.replace("/orchard/api", &dir.path("orchard/api"));
        let check = |workdir: &str| {
            let body = fixture.replace(
                r#"\"cmd\""#,
                &format!(r#"\"workdir\":\"{workdir}\",\"cmd\""#),
            );
            fs::write(dir.path("sessions/log.jsonl"), body).unwrap();
            preview(Path::new(&dir.path("")), &target)
        };

        for path in [
            "alias",
            "alias/missing",
            "removed/../alias",
            "dangling",
            "outside",
            "outside/..",
            "alias/sub/..",
        ] {
            assert_eq!(check(path).held, 1, "{path}");
        }
        if Path::new(&dir.path("orchard/Shared")).exists() {
            assert_eq!(check("../Shared/sub").held, 1);
        }
        assert_eq!(check("no-longer-here").sessions.len(), 1);
    }

    #[test]
    fn preserves_rejected_command_and_following_correction() {
        let dir = Sandbox::new();
        fs::create_dir(dir.path("sessions")).unwrap();
        fs::write(
            dir.path("sessions/log.jsonl"),
            FIXTURE.replace(r#"{\"cmd\":\"test --revision=1\"}"#, "{invalid"),
        )
        .unwrap();
        let report = preview(Path::new(&dir.path("")), &source());
        let mut events = Vec::new();
        report
            .sessions
            .values()
            .next()
            .unwrap()
            .read(|row| {
                events.push(row);
                Ok(())
            })
            .unwrap();
        assert_eq!(events[3]["body"], "{invalid");
        assert_eq!(events[4]["call"], "call_one");
        assert_eq!(events[7]["body"], "Fixed by switching to revision two.");
    }

    #[test]
    fn checks_unterminated_records_before_selecting_a_duplicate() {
        let dir = Sandbox::new();
        fs::create_dir(dir.path("sessions")).unwrap();
        fs::create_dir(dir.path("archived_sessions")).unwrap();
        fs::write(dir.path("sessions/current.jsonl"), FIXTURE).unwrap();
        for (cwd, expected) in [("/orchard/shared", 0), ("/orchard/api", 1)] {
            let tail = serde_json::json!({"type":"turn_context","payload":{"cwd":cwd}});
            fs::write(
                dir.path("archived_sessions/copy.jsonl"),
                format!("{FIXTURE}{tail}"),
            )
            .unwrap();
            let report = preview(Path::new(&dir.path("")), &source());
            assert_eq!(report.sessions.len(), expected);
            assert_eq!(report.incomplete, 1);
        }
    }

    #[test]
    fn ambiguous_or_broken_copies_hold_the_whole_session() {
        for extra in [
            "{\"type\":\"turn_context\",\"payload\":{\"cwd\":\"/orchard/shared\"}}\n",
            "broken\n",
        ] {
            let dir = Sandbox::new();
            fs::create_dir(dir.path("sessions")).unwrap();
            fs::create_dir(dir.path("archived_sessions")).unwrap();
            fs::write(
                dir.path("sessions/recent.jsonl"),
                format!("{FIXTURE}{extra}"),
            )
            .unwrap();
            fs::write(dir.path("archived_sessions/copy.jsonl"), FIXTURE).unwrap();
            let report = preview(Path::new(&dir.path("")), &source());
            assert!(report.sessions.is_empty());
            assert_eq!(report.held, 1);
        }
    }

    #[test]
    fn preview_counts_matching_copies_once_and_holds_uncertain_or_mixed_folders() {
        let dir = Sandbox::new();
        fs::create_dir_all(dir.path("sessions/2026")).unwrap();
        fs::create_dir(dir.path("archived_sessions")).unwrap();
        let active = dir.path("sessions/2026/a.jsonl");
        fs::write(&active, format!("{FIXTURE}unfinished")).unwrap();
        let mut archived = flate2::write::GzEncoder::new(
            fs::File::create(dir.path("archived_sessions/old.jsonl.gz")).unwrap(),
            flate2::Compression::fast(),
        );
        archived.write_all(FIXTURE.as_bytes()).unwrap();
        archived.finish().unwrap();
        symlink(&active, dir.path("sessions/link.jsonl")).unwrap();
        for (name, body) in [
            (
                "elsewhere",
                FIXTURE
                    .replace("0f8fad5b", "af8fad5b")
                    .replace("/orchard/api", "/orchard2"),
            ),
            (
                "shared",
                FIXTURE
                    .replace("0f8fad5b", "bf8fad5b")
                    .replace("/orchard/api", "/orchard/shared"),
            ),
            (
                "mixed",
                FIXTURE
                    .replace("0f8fad5b", "cf8fad5b")
                    .replace("/orchard/api\",\"model", "/orchard/shared\",\"model"),
            ),
            ("missing", FIXTURE.replace("0f8fad5b", "bad")),
            ("invalid", "broken\n".into()),
        ] {
            fs::write(dir.path(&format!("sessions/{name}.jsonl")), body).unwrap()
        }
        let report = preview(Path::new(&dir.path("")), &source());
        assert_eq!(report.sessions.len(), 1);
        assert_eq!(
            (report.duplicates, report.held, report.incomplete),
            (1, 5, 1)
        );
        let session = report.sessions.values().next().unwrap();
        assert!(!session.archived);
        assert_eq!(session.bytes, FIXTURE.len() as u64);
        fs::write(&active, FIXTURE.replace("revision two", "revision six")).unwrap();
        assert!(session.read(|_| Ok(())).is_err());
        let report = preview(Path::new(&dir.path("")), &source());
        assert!(report.sessions.is_empty());
    }

    #[test]
    fn filters_before_upload_and_preserves_call_links_and_usage_evidence() {
        let mut transcript = Transcript::default();
        let events: Vec<_> = FIXTURE
            .lines()
            .map(|line| transcript.event(serde_json::from_str(line).unwrap()))
            .collect();
        let text = serde_json::to_string(&events).unwrap();
        assert!(!text.contains("synthetic_marker") && !text.contains("omit "));
        assert_eq!(events[3]["call"], "call_one");
        assert_eq!(events[4]["call"], "call_one");
        assert_eq!(
            events[4]["body"],
            "failed Result_50%/end.ts\n[redacted]\nhttps://example.test/log"
        );
        assert_eq!(events[5]["last"]["input"], 40);
        assert_eq!(events[6]["kind"], "gap");
        assert_eq!(events[7]["body"], "Fixed by switching to revision two.");
        assert_eq!(events[8]["total"]["input"], 80);
    }

    #[test]
    fn checks_later_frames_of_a_compressed_session_for_project_changes() {
        use ruzstd::encoding::{CompressionLevel, compress};
        let dir = Sandbox::new();
        fs::create_dir(dir.path("archived_sessions")).unwrap();
        let mut encoded = Vec::new();
        compress(FIXTURE.as_bytes(), &mut encoded, CompressionLevel::Fastest);
        let moved = FIXTURE
            .lines()
            .nth(1)
            .unwrap()
            .replace("/orchard/api", "/elsewhere")
            + "\n";
        compress(moved.as_bytes(), &mut encoded, CompressionLevel::Fastest);
        fs::write(dir.path("archived_sessions/session.jsonl.zst"), encoded).unwrap();
        let report = preview(Path::new(&dir.path("")), &source());
        assert_eq!(report.held, 1);
        assert!(report.sessions.is_empty());
    }
}
