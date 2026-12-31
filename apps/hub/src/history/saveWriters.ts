import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { diagnostic, traceDatabase } from "../hubTracing.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import { lockHistory } from "./lockHistory.ts";
import { containsText } from "./searchText.ts";
import { recordedAt } from "./sessionHeader.ts";

import type { Statement } from "effect/sql";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

import type { StorageError } from "../persistence/storageFailure.ts";

type Sql = SqlClient.SqlClient;

export const librarySavePattern = "library[-_ ]?save";
const commentPattern = "library[-_ ]?comment";

export function libraryCall(
  sql: Sql,
  action: "save" | "comment",
  name: Statement.Fragment,
  body: Statement.Fragment,
) {
  const tool = action === "save" ? librarySavePattern : commentPattern;
  const invocation = String.raw`${tool}["'\\\] ]*\(|fleetfrog[ ]+library[ ]+${action}([ ]|$)|executor[ ]+call[ ]+(tools\.)?fleetfrog\.${tool}([ ]|$)`;
  const argument = String.raw`"operation"\s*:\s*"${tool}"|"path"\s*:\s*"(tools\.)?fleetfrog\.${tool}"`;

  return sql`(${name} ~* ${`(^|[._ -])${tool}$`} or ${body} ~* ${invocation}
    or (${name} ~* '(^|[._-])executor([._-]|$)' and replace(${body},chr(92),'') ~* ${argument}))`;
}

const savesByClients = (sql: Sql) => sql`(
  select *,null::uuid as commented_on from client_saves
  union all
  select i.owner,c.id,c.written_at,c.writer_searched,${commentPattern},c.text,c.item_id
  from library_comments c join library_items i on i.id=c.item_id
  where c.written_by is not null and c.edited_at is null
)`;

const shortestText = 16;
const longestWait = "10 minutes";
const clockDifference = "30 seconds";
const savesPerPass = 100;

const indexedParts = /[^\n\t\\'"`$!]{3,}/gu;

export const writtenKey = (sql: Sql, save: Statement.Fragment) => sql`'written:'||${save}`;

export const writtenCommentKey = (sql: Sql, id: Statement.Fragment) =>
  sql`'written-comment:'||${id}`;

const withoutEscapes = (sql: Sql, text: Statement.Fragment) =>
  sql`translate(${text},${"\n\t\\'\"`"},'nt')`;

const madeBetween = (sql: Sql, first: Statement.Fragment, last: Statement.Fragment) =>
  sql`s.at between ${first}-${clockDifference}::interval and ${last}+${longestWait}::interval`;

interface Search {
  readonly owner: UserId;
  readonly calls: Statement.Fragment;
  readonly saves: Statement.Fragment;
}

const matchingCalls = (sql: Sql, { owner, calls, saves }: Search) =>
  sql`with saves as materialized (
      select case when s.commented_on is null then ${writtenKey(sql, sql`s.id`)} else ${writtenCommentKey(sql, sql`s.id`)} end as key,s.id,s.at,s.required_pattern,s.commented_on,${withoutEscapes(sql, sql`s.text`)} as text
      from ${savesByClients(sql)} s where s.owner=${owner} and ${saves}
        and (s.required_pattern=${librarySavePattern} or char_length(${withoutEscapes(sql, sql`s.text`)})>=${shortestText})
    ), calls as materialized (
      select e.session,e.ordinal,e.body,e.details::json->>'name' as tool,${recordedAt(sql, "e")} as at
      from history_sessions h join history_events e using(owner,session)
      where h.owner=${owner} and e.kind='call' and e.ordinal<h.events and ${calls}
        and exists(select 1 from saves)
    )
    select c.session,c.ordinal,array_agg(s.key) as keys
    from calls c join saves s on ${madeBetween(sql, sql`c.at`, sql`c.at`)}
      and ((s.required_pattern=${librarySavePattern} and strpos(c.body,s.id::text)>0)
        or (char_length(s.text)>=${shortestText}
          and (s.required_pattern is distinct from ${librarySavePattern} or c.body !~* ${String.raw`save["'\\ ]*[:=]["'\\ ]*[0-9a-f-]{36}`}) and strpos(${withoutEscapes(sql, sql`c.body`)},s.text)>0))
      and case
        when s.commented_on is not null then strpos(c.body,s.commented_on::text)>0
          and ${libraryCall(sql, "comment", sql`c.tool`, sql`c.body`)}
        when s.required_pattern=${librarySavePattern} then ${libraryCall(sql, "save", sql`c.tool`, sql`c.body`)}
        else s.required_pattern is null or c.body ~* s.required_pattern or c.tool ~* s.required_pattern end
    group by c.session,c.ordinal`;

const markWriters = Effect.fnUntraced(function* (owner: UserId, written: Statement.Fragment) {
  const sql = yield* SqlClient.SqlClient;

  const marked = yield* sql`update history_events e set record_receipts=array(
      select distinct key from unnest(e.record_receipts||w.keys) key
    ) from (${written}) w where e.owner=${owner} and e.session=w.session and e.ordinal=w.ordinal returning 1`;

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

  const ids = sessions.map(({ session }) => session);
  const offsets = sessions.map(({ read }) => read);

  const matches = matchingCalls(sql, {
    owner,
    calls: sql`e.session=batch.session and e.ordinal>=batch.read`,
    saves: madeBetween(sql, sql`recording.started_at`, sql`recording.active_at`),
  });

  yield* markWriters(
    owner,
    sql`select found.*
      from unnest(${ids}::uuid[],${offsets}::integer[]) as batch(session,read)
      join history_sessions recording on recording.owner=${owner} and recording.session=batch.session
      cross join lateral (${matches}) found`,
  );
});

const Unsearched = Schema.Struct({
  owner: UserId,
  id: Schema.String,
  text: Schema.NullOr(Schema.String),
  library: Schema.Boolean,
});

const decodeUnsearched = Schema.decodeUnknownEffect(Schema.Array(Unsearched));

const searchForWriter = Effect.fnUntraced(function* ({
  owner,
  id,
  text,
  library,
}: typeof Unsearched.Type) {
  const sql = yield* SqlClient.SqlClient;

  const parts = text?.match(indexedParts);
  let foundWriter = false;

  if (parts || library) {
    yield* lockHistory(owner);

    const matches = matchingCalls(sql, {
      owner,
      calls: sql.or([
        ...(parts ? [sql.and(parts.map((part) => containsText(sql, part)))] : []),
        ...(library ? [containsText(sql, id)] : []),
      ]),
      saves: sql`s.id=${id}`,
    });

    foundWriter = yield* markWriters(owner, matches);
  }

  yield* sql`update project_records set writer_searched=true where record_id=${id}`;
  yield* sql`update library_changes set writer_searched=true where id=${id}`;
  yield* sql`update library_comments set writer_searched=true where id=${id}`;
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

      const readUnsearched =
        sql`select owner,id,text,required_pattern is not distinct from ${librarySavePattern} as library from ${savesByClients(sql)} saves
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
        traceDatabase,
        oneAtATime.withPermits(1),
        Effect.withSpan("SaveWriters.findWriters", diagnostic("history")),
      );

      yield* repeatInBackground(findWriters, "Finding the sessions that saved problems and files");

      return SaveWriters.of({ findWriters });
    }),
  );
}
