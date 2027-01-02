use super::*;
use crate::hub::rpc::read_exit;
use crate::machine::{MachineKind, platform};
use crate::pairing::{PairError, credentials};
use crate::t3_code::projects::{self, Unavailable as T3Unavailable};
use crate::update::release_version;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::process::Command;
use std::sync::LazyLock;

#[derive(Deserialize)]
struct Examples {
    payload: Vec<Value>,
    success: Vec<Value>,
    error: Vec<Value>,
    #[serde(default)]
    stream: Vec<Value>,
}

static MESSAGES: LazyLock<BTreeMap<String, Examples>> = LazyLock::new(|| {
    let output = Command::new("pnpm")
        .args([
            "--silent",
            "--dir",
            "../../packages/protocol",
            "wire:messages",
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
});

#[test]
fn agent_requests_match_the_hub_payloads() {
    static REQUESTS: LazyLock<Vec<Value>> = LazyLock::new(|| {
        MESSAGES
            .iter()
            .flat_map(|(tag, examples)| {
                examples
                    .payload
                    .iter()
                    .map(move |payload| json!({"tag":tag, "payload":payload}))
            })
            .collect()
    });
    for request in REQUESTS.iter() {
        let tag = request["tag"].as_str().unwrap();
        let sent = if variants::<CoreRequest>("tag").contains(&tag) {
            CoreRequest::deserialize(request).map(|request| request.message(7))
        } else {
            AgentRequest::deserialize(request).map(|request| request.message(7))
        }
        .unwrap_or_else(|error| panic!("{tag}: {error}"));
        assert_eq!(
            sent,
            json!({
                "_tag":"Request", "id":7, "headers":[], "tag":request["tag"], "payload":request["payload"]
            })
        );
    }
}

#[test]
fn connecting_sends_the_capabilities_advertised_later() {
    for request in &MESSAGES["Connect"].payload {
        let capabilities = &request["capabilities"];

        assert_eq!(
            json!(AgentCapabilities::deserialize(capabilities).unwrap()),
            *capabilities
        );
    }
}

#[test]
fn the_connection_reads_its_own_settings_from_every_command() {
    for value in &MESSAGES["Connect"].stream {
        let read = match CoreCommand::deserialize(value).unwrap() {
            CoreCommand::Configure(settings) => Some((
                settings.decompressed_message_limit,
                settings.schedule.live_usage_seconds,
            )),
            CoreCommand::Other => None,
        };
        let sent = match HubCommand::deserialize(value).unwrap() {
            HubCommand::Configure(configuration) => Some((
                configuration.decompressed_message_limit,
                configuration.schedule.live_usage_seconds,
            )),
            _ => None,
        };

        assert_eq!(read, sent);
    }
}

#[test]
fn repeats_only_the_reports_the_hub_must_store() {
    for (tag, examples) in MESSAGES.iter() {
        for payload in &examples.payload {
            let Ok(request) = AgentRequest::deserialize(json!({"tag":tag, "payload":payload}))
            else {
                continue;
            };
            let must_store = match tag.as_str() {
                "ReportAction" => payload["update"]["_tag"] == "Finished",
                "ReportUpdateFailure" => true,
                _ => false,
            };

            assert_eq!(request.repeats_until_stored(), must_store, "{tag}");
        }
    }
}

#[test]
fn commands_keep_their_fields() {
    for value in &MESSAGES["Connect"].stream {
        let command: HubCommand = serde_json::from_value(value.clone()).unwrap();
        if let HubCommand::RunAction { request, .. } = &command {
            assert!(request.is_valid());
        }
        assert_eq!(json!(command), *value);
    }
}

#[test]
fn hub_replies_match_the_agent_decoders() {
    for (tag, examples) in MESSAGES.iter() {
        for error in &examples.error {
            let exit = json!({"_tag":"Failure","cause":[{"_tag":"Fail","error":error}]});
            let failure = error["_tag"].as_str().unwrap();
            if tag == "Pair" {
                match (failure, credentials(&exit)) {
                    ("InvalidPairingCode", Err(PairError::InvalidPairingCode))
                    | ("StorageUnavailable", Err(PairError::StorageUnavailable)) => {}
                    _ => panic!("unexpected Pair response for {failure}"),
                }
            } else {
                assert!(read_exit(&exit).unwrap_err().is_tagged(failure));
            }
        }
        for reply in &examples.success {
            let exit = json!({"_tag":"Success","value":reply});
            if tag != "Pair" {
                assert_eq!(read_exit(&exit).unwrap(), *reply, "{tag}");
            }
            match tag.as_str() {
                "Pair" => {
                    let Ok(pairing) = credentials(&exit) else {
                        panic!("missing pairing credentials")
                    };
                    assert_eq!(json!(pairing), *reply);
                }
                "RegisterArchive" | "BeginArchiveDeletion" => assert!(reply.is_boolean()),
                "TargetVersion" => {
                    assert_eq!(json!({"version":release_version(reply).unwrap()}), *reply)
                }
                "ReportLimits" => {
                    assert_eq!(json!(LimitsTurn::deserialize(reply).unwrap()), *reply)
                }
                "ReadMenuBar" => {
                    assert_eq!(json!(MenuBarReading::deserialize(reply).unwrap()), *reply)
                }
                "ReportT3Code" => {
                    assert_eq!(json!(T3CodeTurn::deserialize(reply).unwrap()), *reply)
                }
                "HistoryPositions" => {
                    assert_eq!(json!(HistoryPositions::deserialize(reply).unwrap()), *reply)
                }
                "ReadSkillList" => {
                    let list = Option::<crate::skills::List>::deserialize(reply).unwrap();

                    assert!(list.iter().all(crate::skills::List::is_safe));
                    assert_eq!(json!(list), *reply)
                }
                "ReadSkillContents" => {
                    assert!(reply.is_null() || reply.as_str().is_some_and(|text| !text.is_empty()))
                }
                "HistoryActivity" => {
                    assert_eq!(
                        json!(HistoryActivityReply::deserialize(reply).unwrap()),
                        *reply
                    )
                }
                "HistoryBatch" => {
                    assert_eq!(json!(HistoryReply::deserialize(reply).unwrap()), *reply)
                }
                "ReportMissingSessions" => {
                    let AwaitedSessions { awaited } = AwaitedSessions::deserialize(reply).unwrap();

                    assert_eq!(json!({ "awaited": awaited }), *reply)
                }
                _ => assert!(reply.is_null(), "{tag}"),
            }
        }
    }
}

#[derive(Debug)]
struct Variants(&'static [&'static str]);

impl std::fmt::Display for Variants {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.0)
    }
}

impl std::error::Error for Variants {}

impl serde::de::Error for Variants {
    fn custom<T: std::fmt::Display>(message: T) -> Self {
        panic!("expected an unknown variant, got {message}")
    }
    fn unknown_variant(_: &str, expected: &'static [&'static str]) -> Self {
        Self(expected)
    }
}

fn variants<T: Deserialize<'static>>(key: &str) -> &'static [&'static str] {
    use serde::de::value::{MapDeserializer, StrDeserializer};
    let result = if key.is_empty() {
        T::deserialize(StrDeserializer::<Variants>::new(""))
    } else {
        T::deserialize(MapDeserializer::<_, Variants>::new([(key, "")].into_iter()))
    };
    result.err().expect("empty variant name").0
}

fn strings_at<'a>(messages: &'a [Value], path: &str) -> BTreeSet<&'a str> {
    let mut values: Vec<_> = messages.iter().collect();
    for key in path.split('.') {
        values = values
            .into_iter()
            .filter_map(|value| value.get(key))
            .flat_map(|field| match field {
                Value::Array(items) => items.as_slice(),
                _ => std::slice::from_ref(field),
            })
            .collect();
    }
    values.into_iter().filter_map(Value::as_str).collect()
}

fn covered<T: Deserialize<'static>>(messages: &[Value], path: &str) {
    let key = if path.ends_with("_tag") { "_tag" } else { "" };
    assert_eq!(
        strings_at(messages, path),
        variants::<T>(key).iter().copied().collect(),
        "{} at {path}",
        std::any::type_name::<T>()
    );
}

#[test]
fn rust_variants_have_examples() {
    assert_eq!(
        MESSAGES.keys().map(String::as_str).collect::<BTreeSet<_>>(),
        variants::<CoreRequest>("tag")
            .iter()
            .chain(variants::<AgentRequest>("tag"))
            .copied()
            .collect()
    );
    let commands = &MESSAGES["Connect"].stream;
    covered::<HubCommand>(commands, "_tag");
    let (t3_projects, commands_with_actions): (Vec<_>, Vec<_>) = commands
        .iter()
        .cloned()
        .partition(|message| message["_tag"] == "T3Projects");
    let (transfers, commands_with_actions): (Vec<_>, Vec<_>) = commands_with_actions
        .iter()
        .cloned()
        .partition(|message| message["_tag"] == "Transfer");
    let (library_folders, actions): (Vec<_>, Vec<_>) = commands_with_actions
        .iter()
        .cloned()
        .partition(|message| message["_tag"] == "ReadLibraryFolder");
    covered::<crate::library_folders::Request>(&library_folders, "request._tag");
    let library_replies = &MESSAGES["ReportLibraryFolder"].payload;
    covered::<crate::library_folders::Reply>(library_replies, "reply._tag");
    covered::<crate::library_folders::Problem>(library_replies, "reply.problem");
    covered::<ActionRequest>(&actions, "request._tag");
    covered::<projects::Request>(&t3_projects, "request._tag");
    covered::<projects::Target>(&t3_projects, "request.changes.project._tag");
    covered::<projects::NewIcon>(&t3_projects, "request.changes.icon._tag");
    covered::<crate::transfer::Request>(&transfers, "request._tag");
    covered::<crate::transfer::Reply>(&MESSAGES["ReportTransfer"].payload, "reply._tag");
    covered::<TrashTarget>(commands, "request.target._tag");
    let replies = &MESSAGES["ReportT3Projects"].payload;
    covered::<projects::Reply>(replies, "reply._tag");
    covered::<projects::Icon>(replies, "reply.projects.icon._tag");
    covered::<projects::Problem>(replies, "reply.results.problem._tag");
    covered::<projects::LeftoverOutcome>(replies, "reply.results.leftovers.outcome");
    covered::<T3Unavailable>(replies, "reply.reason");
    let kinds: BTreeSet<_> = variants::<MachineKind>("")
        .iter()
        .map(|name| {
            serde_json::from_value::<MachineKind>(json!(name))
                .unwrap()
                .into_str()
        })
        .collect();
    for tag in ["Pair", "Connect"] {
        let payload = &MESSAGES[tag].payload;
        covered::<GithubCli>(payload, "info.githubCli._tag");
        assert_eq!(strings_at(payload, "info.system.kind"), kinds, "{tag}");
        assert!(strings_at(payload, "info.platform").contains(platform()));
    }
    let connect = &MESSAGES["Connect"].payload;
    covered::<HistoryTool>(&[json!({"tools":HistoryTool::ALL})], "tools");
    covered::<HistoryTool>(connect, "capabilities.historyTools");
    let mut permissions = strings_at(connect, "capabilities.allowedTiers");
    permissions.extend(
        [
            Tier::Repositories,
            Tier::T3Projects,
            Tier::Skills,
            Tier::LibraryFolders,
        ]
        .map(Tier::as_str),
    );
    assert_eq!(permissions, variants::<Tier>("").iter().copied().collect());

    covered::<crate::skills::State>(&MESSAGES["ReportSkills"].payload, "report.items.state._tag");

    let reports = &MESSAGES["Report"].payload;
    covered::<ScanReport>(reports, "report._tag");
    covered::<FolderStatus>(reports, "report.discoveredRoots.status");
    assert!(!strings_at(reports, "report.roots.status").contains("Unavailable"));
    covered::<RepositoryIdentity>(reports, "report.checkouts.identity._tag");
    covered::<Worktree>(reports, "report.checkouts.worktree._tag");
    covered::<Placement>(reports, "report.checkouts.placement._tag");
    covered::<CheckoutStatus>(reports, "report.checkouts.status._tag");
    covered::<Head>(reports, "report.checkouts.status.git.head._tag");
    covered::<Operation>(reports, "report.checkouts.status.git.operation");
    covered::<WorktreeState>(reports, "report.checkouts.status.git.worktrees.state");
    let actions = &MESSAGES["ReportAction"].payload;
    covered::<ActionUpdate>(actions, "update._tag");
    covered::<ActionOutcome>(actions, "update.outcome._tag");
    covered::<ActionResult>(actions, "update.outcome.result._tag");
    covered::<SkipReason>(actions, "update.outcome.reason._tag");
    covered::<FolderOutcome>(&MESSAGES["ReportFolder"].payload, "outcome._tag");
    let inspections = &MESSAGES["ReportInspection"].payload;
    covered::<InspectionResult>(inspections, "result._tag");
    covered::<RemoteCheck>(inspections, "result.inspection.remote._tag");
    let disk_use = &MESSAGES["ReportDiskUse"].payload;
    covered::<DiskUseResult>(disk_use, "result._tag");
    covered::<DiskUseKind>(disk_use, "result.use.groups.kind");
    covered::<LargeItemKind>(disk_use, "result.use.largeItems.items.kind");
    covered::<HistoryTool>(commands, "collectSessions");
    covered::<HomeLimits>(&MESSAGES["ReportLimits"].payload, "homes._tag");
    covered::<LimitsTurn>(&MESSAGES["ReportLimits"].success, "_tag");
    covered::<T3ThreadAnswer>(&MESSAGES["ReportT3Code"].payload, "answer._tag");
    covered::<T3CodeTurn>(&MESSAGES["ReportT3Code"].success, "_tag");
    let coding_agents = &MESSAGES["ReportCodingAgents"].payload;
    covered::<CodingAgentProgram>(coding_agents, "programs._tag");
    covered::<HistoryTool>(coding_agents, "programs.tool");
    covered::<HistoryTool>(&MESSAGES["HistoryPositions"].payload, "tool");
    covered::<HistoryPositions>(&MESSAGES["HistoryPositions"].success, "_tag");
    covered::<HistoryBatch>(&MESSAGES["HistoryBatch"].payload, "_tag");
    covered::<RepositoryIdentity>(&MESSAGES["HistoryBatch"].payload, "origin.repository._tag");
    covered::<HistoryActivityReply>(&MESSAGES["HistoryActivity"].success, "_tag");
    covered::<HistoryReply>(&MESSAGES["HistoryBatch"].success, "_tag");
}

#[test]
fn git_status_reports_the_wire_file_states() {
    let reports = &MESSAGES["Report"].payload;
    let states = strings_at(reports, "report.checkouts.status.git.changed.items.staged");
    assert_eq!(states, crate::git::parse::FILE_STATES.into_iter().collect());
    for state in states {
        let parsed = crate::git::parse::parse_status(&format!(
            "1 {state}. N... 100644 100644 100644 a b file\0"
        ));
        assert_eq!(parsed.changed.items[0].staged, state);
    }
}

#[test]
fn commands_require_explicit_targets_and_permissions() {
    for (tag, key) in [
        ("Configure", "archiveFolder"),
        ("Configure", "collectSessions"),
        ("Inspect", "worktree"),
        ("Switch", "stashChanges"),
        ("Switch", "discardChanges"),
        ("RemoveWorktree", "discardChanges"),
        ("RemoveWorktree", "deleteBranch"),
        ("Delete", "discardUniqueWork"),
    ] {
        let mut message = MESSAGES["Connect"]
            .stream
            .iter()
            .find(|value| value["_tag"] == tag || value["request"]["_tag"] == tag)
            .unwrap()
            .clone();
        let fields = if message["_tag"] == "RunAction" {
            &mut message["request"]
        } else {
            &mut message
        };
        fields.as_object_mut().unwrap().remove(key).unwrap();
        assert!(
            serde_json::from_value::<HubCommand>(message).is_err(),
            "{tag}.{key}"
        );
    }
}
