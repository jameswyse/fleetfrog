import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const messageEndings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create type message_ending as range (subtype=bytea)`;
  yield* sql`create table history_thread_messages (
    owner text not null references users(id) on delete cascade,
    message text not null,body text not null,ending message_ending not null,
    primary key(owner,message)
  )`;
  yield* sql`create index overlapping_endings on history_thread_messages using gist(ending)`;
  yield* sql`alter table history_sessions add column recheck_messages boolean not null default false`;
  yield* sql`update history_sessions set recheck_messages=true
    where not purged and parent is null and read_events>0
      and (prompts>0 or (owner,session) in (
        select owner,session from history_thread_evidence where sent_at is not null
      ))`;
  yield* sql`create index unchecked_messages on history_sessions(owner,session) where recheck_messages`;
});
