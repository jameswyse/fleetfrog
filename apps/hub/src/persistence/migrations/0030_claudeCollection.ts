import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const claudeCollection = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table claude_collection (
    owner text not null references users(id) on delete cascade,
    machine text not null,
    started_at timestamptz not null default now(),
    primary key(owner,machine)
  )`;

  yield* sql`insert into claude_collection(owner,machine,started_at)
    select distinct s.owner,s.machine,m.paired_at::timestamptz
    from retained_history_sessions s join machines m on m.id=s.machine
    where s.tool='claude-code'`;

  yield* sql`alter table history_sessions
    add column claude_collector text,
    add foreign key(owner,claude_collector) references claude_collection(owner,machine)`;
  yield* sql`update history_sessions s set claude_collector=s.machine
    from claude_collection c where s.owner=c.owner and s.machine=c.machine
      and s.claude_session is not null and not s.purged`;

  yield* sql`create or replace function clear_session_metadata() returns trigger language plpgsql as $$
  begin
    new.assigned_project := null;
    new.previous_projects := '{}';
    new.claude_session := null;
    new.claude_collector := null;
    new.subagent := null;
    new.parent := null;
    new.folder := null;
    new.repository := null;
    new.started_at := null;
    new.active_at := null;
    new.prompts := 0;
    new.title := null;
    new.reply := null;
    return new;
  end
  $$`;

  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,counted_chain is not distinct from chain as counted,
      case when claude_session is null then 'codex' else 'claude-code' end as tool,
      coalesce(claude_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,title,reply,claude_collector
    from history_sessions where not purged`;
});
