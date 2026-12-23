import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

const approval = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    checkout_json: Schema.fromJsonString(
      Schema.Struct({
        identity: Schema.TaggedUnion({
          Remote: { host: Schema.NonEmptyString, path: Schema.NonEmptyString },
          RootCommit: { sha: Schema.NonEmptyString },
        }),
      }),
    ),
  }),
);

export const historyTools = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_sources add column tool text not null default 'codex'
    check (tool in ('codex','claude-code')), add column repository text`;

  const sources = yield* sql`select s.id,c.checkout_json from history_sources s
    join checkouts c on c.machine_id=s.machine and c.path=s.folder where s.active`;

  for (const row of sources) {
    const source = approval(row);

    if (Option.isSome(source)) {
      const key = repositoryKey(source.value.checkout_json.identity);

      if (!key.includes("\0") && key.length <= 2048) {
        yield* sql`update history_sources set repository=${key} where id=${source.value.id}`;
      }
    }
  }

  yield* sql`update history_sources set active=false where active and repository is null`;
  yield* sql`alter table history_sources add check (not active or repository is not null)`;
  yield* sql`drop index active_history_source`;
  yield* sql`create unique index active_history_source
    on history_sources(owner,machine,project,folder,tool) where active`;

  yield* sql`alter table history_sessions add column claude_session uuid
    check (not purged or claude_session is null)`;
  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as import_project,
      source,machine,events,target,usage_summary,
      case when claude_session is null then 'codex' else 'claude-code' end as tool,
      coalesce(claude_session,session) as native_session
    from history_sessions where not purged`;
  yield* sql`alter function clear_session_project() rename to clear_session_metadata`;
  yield* sql`alter trigger clear_session_project on history_sessions rename to clear_session_metadata`;
  yield* sql`create or replace function clear_session_metadata() returns trigger language plpgsql as $$
  begin
    new.assigned_project := null;
    new.claude_session := null;
    return new;
  end
  $$`;
});
