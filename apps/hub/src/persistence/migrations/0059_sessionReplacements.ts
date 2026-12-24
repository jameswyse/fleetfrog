import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionReplacements = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table history_replacements (
    owner text not null, session uuid not null,
    pieces integer not null default 0, chain text not null default '',
    events integer not null default 0, target integer not null, pending integer not null default 0,
    started_at timestamptz, active_at timestamptz, prompts integer not null default 0, reply text,
    parent uuid, folder text, repository text,
    updated_at timestamptz not null default now(),
    primary key(owner,session),
    foreign key(owner,session) references history_sessions on delete cascade
  )`;
  yield* sql`create table history_replacement_events (
    owner text not null, session uuid not null, ordinal integer not null,
    kind text not null, body text, details text not null, prompt boolean not null,
    record_receipts text[],
    primary key(owner,session,ordinal),
    foreign key(owner,session) references history_replacements on delete cascade
  )`;
  yield* sql`create table history_replacement_parts (
    owner text not null, session uuid not null, piece integer not null, data text not null,
    primary key(owner,session,piece),
    foreign key(owner,session) references history_replacements on delete cascade
  )`;
  yield* sql`alter table history_sessions
    add column replaced integer not null default 0,
    add column moves jsonb not null default '[]'`;

  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,counted_chain is not distinct from chain as counted,
      coalesce(source_tool,'codex') as tool,
      coalesce(source_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,title,reply,claude_collector,
      usage_unresolved,sender,starter,copy_of,unshared,unplaced_fork_of,fork_seen_at,worked,
      activity_reader>0 as has_activity,
      calls_prepared_from is not distinct from (chain || '/' || activity_events::text || '/' || activity_chain) as calls_prepared,
      jsonb_array_length(moves) as numbering
    from history_sessions where not purged`;

  yield* sql`create function discard_replacement() returns trigger language plpgsql as $$
  begin
    new.moves := '[]';
    delete from history_replacements where owner=new.owner and session=new.session;
    return new;
  end
  $$`;
  yield* sql`create trigger discard_replacement before update of purged on history_sessions
    for each row when (new.purged) execute function discard_replacement()`;
});
