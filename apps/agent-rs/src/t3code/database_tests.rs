use rusqlite::Connection;
use std::fs;

use super::{Favicons, T3CodeRead, read_t3code};
use crate::protocol::{ProjectIcon, T3CodeReading, T3CodeThreadState::*};
use crate::test_support::Sandbox;

fn database(file: &str, folder: &str) -> Connection {
    let db = Connection::open(file).unwrap();
    db.execute_batch("
        create table effect_sql_migrations (migration_id integer primary key, name text);
        insert into effect_sql_migrations values (54, 'ProjectionThreadsAutoSettleDisabledAt');
        create table projection_projects (project_id text primary key, title text, workspace_root text,
            project_icon_json text, favicon_path text, auto_pull integer, updated_at text, deleted_at text);
    ").unwrap();
    db.execute(
        "insert into projection_projects values
        ('shop','Shop',?1,null,null,1,'2020-01-01T00:00:00.000Z',null)",
        [folder],
    )
    .unwrap();
    db
}

async fn read(file: &str) -> T3CodeRead {
    read_t3code(file, true, &mut Favicons::new()).await
}

#[tokio::test]
async fn reads_sessions_and_icons_and_reports_missing_columns() {
    let home = Sandbox::new();
    let file = home.path("userdata/state.sqlite");
    fs::create_dir(home.path("userdata")).unwrap();
    assert_eq!(read(&file).await.status.reading, T3CodeReading::NotFound);
    assert!(!std::path::Path::new(&file).exists());
    let shop = home.path("shop");
    fs::create_dir(&shop).unwrap();
    fs::write(home.path("shop/favicon.svg"), "<svg/>").unwrap();
    let db = database(&file, &shop);
    db.execute_batch("
        create table projection_threads (thread_id text primary key, project_id text, title text,
            worktree_path text, archived_at text, deleted_at text, updated_at text,
            pending_approval_count integer, pending_user_input_count integer);
        create table projection_thread_sessions (thread_id text primary key, status text, active_turn_id text);
        insert into projection_threads values
            ('ask','shop','Ask',null,null,null,'2020-01-03T00:00:00.000Z',1,0),
            ('run','shop','Run','/trees/run',null,null,'2020-01-02T00:00:00.000Z',0,0),
            ('old','shop','Old',null,null,null,'2020-01-01T00:00:00.000Z',0,0);
        insert into projection_thread_sessions values ('ask','running',null),('run','idle','turn');
    ").unwrap();
    let result = read(&file).await;
    let T3CodeReading::Read {
        projects,
        threads,
        thread_count,
        unread_records,
        ..
    } = result.status.reading
    else {
        panic!()
    };
    assert_eq!((thread_count, unread_records), (3, 0));
    assert_eq!(threads.len(), 2);
    assert_eq!((&threads[0].path, threads[0].state), (&shop, Waiting));
    assert_eq!(
        (
            threads[1].path.as_str(),
            threads[1].worktree,
            threads[1].state
        ),
        ("/trees/run", true, Working)
    );
    assert!(projects[0].auto_pull);
    assert_eq!(result.icons.len(), 1);
    let icon = &result.icons[0];
    assert_eq!(icon.base64, "PHN2Zy8+");
    assert_eq!(icon.media_type, "image/svg+xml");
    assert_eq!(
        projects[0].icon,
        Some(ProjectIcon::Image {
            id: icon.id.clone()
        })
    );
    fs::write(home.path("outside.svg"), "outside").unwrap();
    std::os::unix::fs::symlink(home.path("outside.svg"), home.path("shop/link.svg")).unwrap();
    db.execute_batch("update projection_projects set favicon_path='link.svg'")
        .unwrap();
    let linked = read(&file).await;
    assert!(matches!(linked.status.reading, T3CodeReading::Read { .. }));
    assert!(linked.icons.is_empty());

    db.execute_batch("alter table projection_threads drop column worktree_path")
        .unwrap();
    let T3CodeReading::Unreadable { message, schema } = read(&file).await.status.reading else {
        panic!()
    };
    assert!(message.contains("projection_threads.worktree_path"));
    assert_eq!(schema.unwrap().migration, 54);
}

#[tokio::test]
async fn reads_v2_runs_and_pending_requests_and_skips_malformed_threads() {
    let home = Sandbox::new();
    fs::create_dir(home.path("userdata")).unwrap();
    let file = home.path("userdata/statev2.sqlite");
    let db = database(&file, &home.path("shop"));
    db.execute_batch(r#"
        insert into effect_sql_migrations values (55, 'OrchestrationV2');
        create table orchestration_v2_projection_threads (thread_id text primary key, project_id text,
            title text, payload_json text, archived_at text, deleted_at text, updated_at text);
        create table orchestration_v2_projection_runs (thread_id text, status text);
        create table orchestration_v2_projection_runtime_requests (thread_id text, kind text, status text);
        insert into orchestration_v2_projection_threads values
            ('ask','shop','Ask','{"worktreePath":null,"lineage":{"relationshipToParent":"subagent"}}',null,null,'2020-01-04T00:00:00.000Z'),
            ('run','shop','Run','{"worktreePath":"/trees/run","lineage":{"relationshipToParent":null}}',null,null,'2020-01-03T00:00:00.000Z'),
            ('auth','shop','Auth','{"worktreePath":"/trees/auth","lineage":{"relationshipToParent":null}}',null,null,'2020-01-02T00:00:00.000Z'),
            ('done','shop','Done','{"worktreePath":null,"lineage":{"relationshipToParent":"subagent"}}',null,null,'2020-01-01T00:00:00.000Z'),
            ('bad','shop','Bad','{}',null,null,'2020-01-01T00:00:00.000Z');
        insert into orchestration_v2_projection_runs values ('ask','running'),('run','waiting'),('done','completed');
        insert into orchestration_v2_projection_runtime_requests values
            ('ask','user_input','pending'),('run','permission','resolved'),
            ('auth','auth_refresh','pending'),('done','user_input','pending');
    "#).unwrap();
    let T3CodeReading::Read {
        schema,
        threads,
        thread_count,
        unread_records,
        ..
    } = read(&file).await.status.reading
    else {
        panic!()
    };
    assert_eq!(schema.migration, 55);
    assert_eq!((thread_count, unread_records), (4, 1));
    assert_eq!(
        threads
            .iter()
            .map(|t| (t.id.as_str(), t.state))
            .collect::<Vec<_>>(),
        [("ask", Waiting), ("run", Working), ("auth", Idle)]
    );
    assert_eq!(threads[1].path, "/trees/run");
}
