import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { diagnostic } from "../hubTracing.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import { lockHistory } from "./lockHistory.ts";
import { containsText } from "./searchText.ts";
import { recordedAt } from "./sessionHeader.ts";

import type { Statement } from "effect/sql";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

import type { StorageError } from "../persistence/storageFailure.ts";

type Sql = SqlClient.SqlClient;

const shortestText = 16;
const longestWait = "10 minutes";
const clockDifference = "30 seconds";
const savesPerPass = 100;

const indexedParts = /[^\n\t\\'"`$!]{3,}/gu;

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

  const marked = yield* sql`with saves as materialized (
      select ${writtenKey(sql, sql`s.id`)} as key,s.at,s.required_pattern,${withoutEscapes(sql, sql`s.text`)} as text
      from client_saves s where s.owner=${owner} and ${saves}
        and char_length(${withoutEscapes(sql, sql`s.text`)})>=${shortestText}
    ), calls as materialized (
      select e.session,e.ordinal,e.body,e.details::json->>'name' as tool,${recordedAt(sql, "e")} as at
      from history_sessions h join history_events e using(owner,session)
      where h.owner=${owner} and e.kind='call' and e.ordinal<h.events and ${calls}
        and exists(select 1 from saves)
    ), written as (
      select c.session,c.ordinal,array_agg(s.key) as keys
      from calls c join saves s on ${madeBetween(sql, sql`c.at`, sql`c.at`)}
        and strpos(${withoutEscapes(sql, sql`c.body`)},s.text)>0
        and (s.required_pattern is null or c.body ~* s.required_pattern or c.tool ~* s.required_pattern)
      group by c.session,c.ordinal
    )
    update history_events e set record_receipts=array(
      select distinct key from unnest(e.record_receipts||w.keys) key
    ) from written w where e.owner=${owner} and e.session=w.session and e.ordinal=w.ordinal returning 1`;

  return marked.length > 0;
});

interface NewEvents {
  readonly session: typeof SessionId.Type;
  readonly read: number;
}

export const markWritersIn = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly NewEvents[],
) {
  const sql = yield* SqlClient.SqlClient;

  for (const { session, read } of sessions) {
    const sessionTime = (column: "started_at" | "active_at") =>
      sql`(select ${sql(column)} from history_sessions where owner=${owner} and session=${session})`;

    yield* markWriters({
      owner,
      calls: sql`e.session=${session} and e.ordinal>=${read}`,
      saves: madeBetween(sql, sessionTime("started_at"), sessionTime("active_at")),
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
  let foundWriter = false;

  if (parts) {
    yield* lockHistory(owner);
    foundWriter = yield* markWriters({
      owner,
      calls: sql.and(parts.map((part) => containsText(sql, part))),
      saves: sql`s.id=${id}`,
    });
  }

  yield* sql`update project_records set writer_searched=true where record_id=${id}`;
  yield* sql`update library_versions set writer_searched=true where save_id=${id}`;
  yield* sql`update library_archives set writer_searched=true where id=${id}`;

  return foundWriter;
});

export class SaveWriters extends Context.Service<
  SaveWriters,
  { readonly findWriters: Effect.Effect<void, StorageError> }
>()("fleetfrog/SaveWriters") {
  static readonly layer = Layer.effect(
    SaveWriters,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const notices = yield* ChangeNotices;
      const oneAtATime = yield* Semaphore.make(1);

      const readUnsearched = sql`select owner,id,text from client_saves
        where not writer_searched order by at limit ${savesPerPass}`.pipe(
        Effect.flatMap(decodeUnsearched),
      );

      const findWriters = readUnsearched.pipe(
        Effect.tap(
          Effect.forEach(
            (unsearched) =>
              sql
                .withTransaction(searchForWriter(unsearched))
                .pipe(
                  Effect.tap((foundWriter) =>
                    notices.publish(unsearched.owner, foundWriter ? ["saves"] : []),
                  ),
                ),
            { discard: true },
          ),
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
