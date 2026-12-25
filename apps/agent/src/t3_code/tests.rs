use super::*;
use crate::test_support::Sandbox;

const QUICK: Patience = Patience {
    answer: Duration::from_millis(400),
    exit: Duration::from_millis(400),
};

fn fake_t3(home: &Sandbox, script: &str) -> PathBuf {
    let source = home.path("t3.sh");
    let launcher = PathBuf::from(home.path(".local/bin/t3"));

    std::fs::create_dir_all(launcher.parent().unwrap()).unwrap();
    std::fs::write(&source, format!("#!/bin/sh\n{script}\n")).unwrap();

    let written_by_a_process_that_has_exited = std::process::Command::new("install")
        .args(["-m", "755", &source])
        .arg(&launcher)
        .status()
        .unwrap();

    assert!(written_by_a_process_that_has_exited.success());
    launcher
}

async fn read(launcher: &Path, thread: &str) -> T3ThreadAnswer {
    read_thread(launcher, thread.into(), PATIENCE, &Cancel::new()).await
}

#[test]
fn finds_t3_on_the_path_before_its_usual_folder() {
    let home = Sandbox::new();
    let usual = fake_t3(&home, "exit 0");
    let other = PathBuf::from(home.path("tools"));

    std::fs::create_dir(&other).unwrap();

    let path = std::env::join_paths([Path::new("relative"), &other]).unwrap();
    let home_directory = PathBuf::from(home.path(""));

    assert_eq!(
        find_program("t3", Some(&path), &home_directory),
        Some(usual)
    );

    std::fs::write(other.join("t3"), "").unwrap();
    assert_eq!(
        find_program("t3", Some(&path), &home_directory),
        Some(other.join("t3"))
    );
    assert_eq!(find_program("t3", None, &other), None);
}

#[test]
fn accepts_only_ids_that_cannot_be_read_as_anything_else() {
    for id in [
        "mcp:launch:0a1b",
        "thread:import:0a1b",
        "0f8fad5b-d9cb-469f-a165-70867728950e",
        "a.b_c",
    ] {
        assert!(is_thread_id(id), "{id}");
    }

    let long = "a".repeat(201);

    for id in [
        "",
        "-h",
        "--base-dir=/tmp",
        "a b",
        "a/b",
        "a\nb",
        "é",
        &long,
    ] {
        assert!(!is_thread_id(id), "{id}");
    }
}

#[test]
fn reads_only_t3_codes_own_version() {
    assert_eq!(
        parse_version(b"t3 v0.1.18-nightly.20260101.1\n").as_deref(),
        Some("0.1.18-nightly.20260101.1")
    );

    for other in ["", "0.1.18", "t3 vNext", "t3 v1 <b>", "create-t3-app 7.0.0"] {
        assert_eq!(parse_version(other.as_bytes()), None, "{other}");
    }
}

#[tokio::test]
async fn asks_for_one_thread_without_its_messages_and_keeps_only_its_title_and_link() {
    let home = Sandbox::new();
    let launcher = fake_t3(
        &home,
        r#"[ "$*" = "thread show mcp:one --json --messages 0" ] || exit 9
echo '{"thread":{"threadId":"mcp:one","title":"Water the seedlings","link":"https://app.t3.codes/threads/shed/mcp%3Aone","branch":"private"},"messages":[{"text":"private"}],"error":"private"}'"#,
    );

    assert_eq!(
        read(&launcher, "mcp:one").await,
        T3ThreadAnswer::Read {
            thread: "mcp:one".into(),
            title: "Water the seedlings".into(),
            link: Some("https://app.t3.codes/threads/shed/mcp%3Aone".into()),
        }
    );
    assert_eq!(
        read(&launcher, "mcp:two").await,
        T3ThreadAnswer::Failed {
            thread: "mcp:two".into()
        }
    );
}

#[tokio::test]
async fn reads_a_thread_from_a_version_that_gives_no_link() {
    let home = Sandbox::new();
    let launcher = fake_t3(
        &home,
        r#"echo '{"thread":{"threadId":"one","title":"Water the seedlings"}}'"#,
    );

    assert_eq!(
        read(&launcher, "one").await,
        T3ThreadAnswer::Read {
            thread: "one".into(),
            title: "Water the seedlings".into(),
            link: None,
        }
    );
}

#[tokio::test]
async fn tells_a_deleted_thread_from_a_t3_code_that_cannot_answer() {
    let home = Sandbox::new();
    let launcher = fake_t3(
        &home,
        r#"case "$3" in
  gone) echo "Thread gone is no longer available. Thread ids belong to one environment." >&2; exit 1;;
  stopped) echo "No running T3 Code server uses this folder." >&2; exit 1;;
  another) echo '{"thread":{"threadId":"one","title":"Another thread"}}';;
  garbled) echo '{"thread":';;
esac"#,
    );

    assert_eq!(
        read(&launcher, "gone").await,
        T3ThreadAnswer::Missing {
            thread: "gone".into()
        }
    );

    for thread in ["stopped", "another", "garbled"] {
        assert_eq!(
            read(&launcher, thread).await,
            T3ThreadAnswer::Failed {
                thread: thread.into()
            }
        );
    }
}

#[tokio::test]
async fn lets_t3_code_finish_when_it_prints_too_much() {
    let home = Sandbox::new();
    let finished = home.path("finished");
    let launcher = fake_t3(
        &home,
        &format!(
            r#"printf '{{"thread":{{"threadId":"one","title":"Water the seedlings"}}}}%3000000s' '' && exec >&- && sleep 0.2 && touch '{finished}'"#
        ),
    );

    assert_eq!(
        read(&launcher, "one").await,
        T3ThreadAnswer::Failed {
            thread: "one".into()
        }
    );
    assert!(Path::new(&finished).exists());
}

#[tokio::test]
async fn gives_t3_code_time_to_sign_out_when_it_is_slow_or_the_agent_stops() {
    let home = Sandbox::new();
    let started = home.path("started");
    let signed_out = home.path("signed-out");
    let launcher = fake_t3(
        &home,
        &format!(
            "trap 'sleep 0.1; touch \"{signed_out}\"; exit 143' TERM\ntouch '{started}'\nwhile :; do sleep 0.02; done"
        ),
    );
    let failed = T3ThreadAnswer::Failed {
        thread: "one".into(),
    };
    let patience = Patience {
        exit: Duration::from_secs(5),
        ..QUICK
    };

    assert_eq!(
        read_thread(&launcher, "one".into(), patience, &Cancel::new()).await,
        failed
    );
    assert!(Path::new(&signed_out).exists());

    std::fs::remove_file(&signed_out).unwrap();
    std::fs::remove_file(&started).unwrap();

    let stop = Cancel::new();
    let stopping = async {
        while !Path::new(&started).exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }

        stop.cancel();
    };
    let (answer, ()) = tokio::join!(
        read_thread(&launcher, "one".into(), PATIENCE, &stop),
        stopping
    );

    assert_eq!(answer, failed);
    assert!(Path::new(&signed_out).exists());
}

#[tokio::test]
async fn ends_a_t3_code_that_ignores_being_asked_to_stop() {
    let home = Sandbox::new();
    let launcher = fake_t3(&home, "trap '' TERM\nwhile :; do sleep 0.02; done");
    let answer = tokio::time::timeout(
        Duration::from_secs(10),
        read_thread(&launcher, "one".into(), QUICK, &Cancel::new()),
    )
    .await;

    assert_eq!(
        answer.unwrap(),
        T3ThreadAnswer::Failed {
            thread: "one".into()
        }
    );
}

#[tokio::test]
async fn keeps_the_last_version_while_t3_code_cannot_say() {
    let home = Sandbox::new();
    let launcher = fake_t3(&home, "exit 1");
    let last = Some("0.1.17".to_string());

    assert_eq!(
        read_version(&launcher, last.clone(), QUICK, &Cancel::new()).await,
        last
    );

    let launcher = fake_t3(&home, "echo 'Another program called t3'");

    assert_eq!(
        read_version(&launcher, last, QUICK, &Cancel::new()).await,
        None
    );
}

#[test]
fn rests_far_longer_than_it_works_and_longer_still_while_t3_code_fails() {
    let second = Duration::from_secs(1);

    assert_eq!(rest_after(second, 0), Duration::from_secs(40));
    assert_eq!(rest_after(second, 1), Duration::from_secs(60));
    assert_eq!(rest_after(second, 3), Duration::from_secs(240));
    assert_eq!(rest_after(second, 1000), Duration::from_secs(3600));
}
