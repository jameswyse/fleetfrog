import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { diagnostic } from "../hubTracing.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import { lockHistory } from "./lockHistory.ts";
import { containsText } from "./searchText.ts";

import type { Statement } from "effect/sql";

import type { StorageError } from "../persistence/storageFailure.ts";

type Sql = SqlClient.SqlClient;

const shortestText = 16;
const longestWait = "10 minutes";
const clockDifference = "30 seconds";
const savesPerPass = 100;

const indexedParts = /[^\n\t\\'"`]{3,}/gu;

export const writtenKey = (sql: Sql, save: Statement.Fragment) => sql`'written:'||${save}`;

const withoutEscapes = (sql: Sql, text: Statement.Fragment) =>
  sql`translate(${text},${"\n\t\\'\"`"},'nt')`;

const madeBetween = (sql: Sql, first: Statement.Fragment, last: Statement.Fragment) =>
  sql`s.at between ${first}-${clockDifference}::interval and ${last}+${longestWait}::interval`;

interface Search {
  readonly owner: UserId;
  readonly calls: Statement.Fragment;
  readonly saves: Statement.Fragment;
}

const markWriters = Effect.fnUntraced(function* ({ owner, calls, saves }: Search) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with saves as materialized (
      select ${writtenKey(sql, sql`s.id`)} as key,s.at,s.beside,${withoutEscapes(sql, sql`s.text`)} as text
      from client_saves s where s.owner=${owner} and ${saves}
        and char_length(${withoutEscapes(sql, sql`s.text`)})>=${shortestText}
    ), calls as materialized (
      select e.id,e.body,case when pg_input_is_valid(e.details::json->>'at','timestamptz')
        then (e.details::json->>'at')::timestamptz end as at
      from history_sessions h join history_events e using(owner,session)
      where h.owner=${owner} and e.kind='call' and e.ordinal<h.events and ${calls}
        and exists(select 1 from saves)
    ), written as (
      select c.id,array_agg(s.key) as keys
      from calls c join saves s on ${madeBetween(sql, sql`c.at`, sql`c.at`)}
        and strpos(${withoutEscapes(sql, sql`c.body`)},s.text)>0
        and (s.beside is null or c.body ~* s.beside)
      group by c.id
    )
    update history_events e set record_receipts=array(
      select distinct key from unnest(e.record_receipts||w.keys) key
    ) from written w where e.id=w.id`;
});

interface NewEvents {
  readonly session: typeof SessionId.Type;
  readonly read: number;
}

const decodeNewEvents = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, read: Count })),
);

export const markWritersIn = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly NewEvents[],
) {
  const sql = yield* SqlClient.SqlClient;

  const duringSaves = yield* sql`select n.session,n.read
    from jsonb_to_recordset(${JSON.stringify(sessions)}::jsonb) as n(session uuid,read integer)
    join history_sessions h on h.owner=${owner} and h.session=n.session
    where exists(select 1 from client_saves s where s.owner=${owner}
      and ${madeBetween(sql, sql`h.started_at`, sql`h.active_at`)})`.pipe(
    Effect.flatMap(decodeNewEvents),
  );

  for (const { session, read } of duringSaves) {
    yield* markWriters({
      owner,
      calls: sql`e.session=${session} and e.ordinal>=${read}`,
      saves: sql`exists(select 1 from history_sessions h where h.owner=${owner}
        and h.session=${session} and ${madeBetween(sql, sql`h.started_at`, sql`h.active_at`)})`,
    });
  }
});

const Unsearched = Schema.Struct({
  owner: UserId,
  id: Schema.String,
  text: Schema.NullOr(Schema.String),
});

const decodeUnsearched = Schema.decodeUnknownEffect(Schema.Array(Unsearched));

const searchForWriter = Effect.fnUntraced(function* ({ owner, id, text }: typeof Unsearched.Type) {
  const sql = yield* SqlClient.SqlClient;

  const parts = text?.match(indexedParts);

  if (parts) {
    yield* lockHistory(owner);
    yield* markWriters({
      owner,
      calls: sql.and(parts.map((part) => containsText(sql, part))),
      saves: sql`s.id=${id}`,
    });
  }

  yield* sql`update project_records set writer_searched=true where record_id=${id}`;
  yield* sql`update library_versions set writer_searched=true where save_id=${id}`;
});

export class SaveWriters extends Context.Service<
  SaveWriters,
  { readonly findWriters: Effect.Effect<void, StorageError> }
>()("fleetfrog/SaveWriters") {
  static readonly layer = Layer.effect(
    SaveWriters,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const oneAtATime = yield* Semaphore.make(1);

      const readUnsearched = sql`select owner,id,text from client_saves
        where not writer_searched order by at limit ${savesPerPass}`.pipe(
        Effect.flatMap(decodeUnsearched),
      );

      const findWriters = readUnsearched.pipe(
        Effect.tap(
          Effect.forEach((unsearched) => sql.withTransaction(searchForWriter(unsearched)), {
            discard: true,
          }),
        ),
        Effect.repeat({ until: ({ length }) => length < savesPerPass }),
        Effect.asVoid,
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.withTracerEnabled(false),
        oneAtATime.withPermits(1),
        Effect.withSpan("SaveWriters.findWriters", diagnostic("history")),
      );

      yield* repeatInBackground(findWriters, "Finding the sessions that saved records and files");

      return SaveWriters.of({ findWriters });
    }),
  );
}
