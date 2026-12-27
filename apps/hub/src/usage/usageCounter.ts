import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId, Usage } from "@fleetfrog/protocol/domain/history";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { catchUpSessions, type StaleSession } from "../history/catchUpSessions.ts";
import { lockHistory } from "../history/lockHistory.ts";
import { readTime } from "../history/sessionSummary.ts";
import { diagnostic } from "../hubTracing.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import { codexTurnKey, modelResponses, type ModelResponse } from "./modelResponses.ts";
import { readBranches } from "./recordedBranch.ts";
import { totalsBy, usageRows } from "./usageTotals.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

const decodeUsage = Schema.decodeUnknownResult(
  Schema.Array(Schema.Struct({ details: Schema.fromJsonString(Usage) })),
);

const decodeCopies = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, key: Schema.String })),
);

export interface HeldResponse extends ModelResponse {
  readonly key: string;
  readonly at: string;
}

function heldKeys({ key, copyKey }: HeldResponse) {
  return copyKey ? [key, copyKey] : [key];
}

export function responseKeys(response: HeldResponse) {
  return response.coveredBy ? [response.key, response.coveredBy] : heldKeys(response);
}

const decodePeerReports = Schema.decodeUnknownResult(
  Schema.Array(Schema.Struct({ session: SessionId, details: Schema.fromJsonString(Usage) })),
);

type RecordedUsage = { readonly session: typeof SessionId.Type; readonly details: Usage };

function legacyReports(reports: readonly RecordedUsage[]) {
  const keys = new Map<Usage, string>();

  for (const recorded of Map.groupBy(reports, ({ session }) => session).values()) {
    let anchor: string | null = null;
    let offset = 0;

    for (const { details } of recorded.toReversed()) {
      const { last, turn, total } = details;

      if (total) {
        anchor = codexTurnKey(details);
        offset = 0;
      }

      if (anchor && last) {
        keys.set(details, JSON.stringify([anchor, offset, turn, last.input, last.output]));
      }

      offset++;
    }
  }

  return keys;
}

export const copiedResponseIds = Effect.fnUntraced(function* (
  owner: UserId,
  reports: readonly RecordedUsage[],
) {
  const missing = reports.flatMap(({ session, details }) => {
    const key = codexTurnKey(details);

    return key && details.last && !details.responseId ? [{ session, key }] : [];
  });

  if (!missing.length) {
    return (report: Usage) => report;
  }

  const sql = yield* SqlClient.SqlClient;

  const copies = yield* sql`with peers as (
    select distinct r.session from jsonb_to_recordset(${JSON.stringify(missing)}::jsonb) m(session uuid,key text)
    join history_responses r on r.owner=${owner} and r.key=m.key and r.session<>m.session
  )
  select e.session,e.details from peers p join history_events e using(session)
  join history_sessions s on s.owner=e.owner and s.session=e.session
  where e.owner=${owner} and e.kind='usage' and e.ordinal<s.events
  order by e.session,e.ordinal`;

  const parsed = decodePeerReports(copies);

  if (parsed._tag === "Failure" || !parsed.success.length) {
    return (report: Usage) => report;
  }

  const ids = new Map<string, string | null>();

  for (const [{ responseId }, key] of legacyReports(parsed.success)) {
    if (responseId) {
      ids.set(key, ids.has(key) && ids.get(key) !== responseId ? null : responseId);
    }
  }

  const keys = legacyReports(reports);

  return (report: Usage) => {
    const key = keys.get(report);
    const responseId = key && ids.get(key);

    return responseId && !report.responseId ? { ...report, responseId } : report;
  };
});

export const bucketMillis = 15 * 60 * 1000;

export function heldResponses(
  session: string,
  { responses, unusable }: ReturnType<typeof modelResponses>,
) {
  const times = responses.map(({ at }) => readTime(at));
  let latest = times.find((time) => time !== null);

  if (latest === undefined) {
    return { held: [], unusable: [...unusable, ...responses.flatMap(({ reports }) => reports)] };
  }

  const held: HeldResponse[] = [];

  for (const [index, response] of responses.entries()) {
    latest = times[index] ?? latest;

    held.push({
      ...response,
      key: response.key ?? `${session}/${index}`,
      at: latest,
    });
  }

  return { held, unusable };
}

function bucketStart({ at }: HeldResponse) {
  return new Date(Math.floor(Date.parse(at) / bucketMillis) * bucketMillis).toISOString();
}

export const countedElsewhere = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: ReadonlyArray<typeof SessionId.Type>,
  keys?: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select r.session,r.key from history_responses r
    where r.owner=${owner} and r.session=any(${sessions}::uuid[])
      ${keys ? sql`and r.key=any(${keys}::text[])` : sql``} and exists (
        select 1 from history_responses o
        where o.owner=r.owner and o.key=r.key and (o.at,-o.output,o.session)<(r.at,-r.output,r.session)
        offset 0
      )`.pipe(Effect.flatMap(decodeCopies));
});

const countSession = Effect.fnUntraced(function* ({ owner, session }: StaleSession) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockHistory(owner);
  yield* sql`select 1 from history_sessions where owner=${owner} and session=${session} for update`;

  const rows = yield* sql`select e.details from history_events e
    join history_sessions s using(owner,session)
    where e.owner=${owner} and e.session=${session} and e.kind='usage' and e.ordinal<s.events
    order by e.ordinal`;

  const reports = decodeUsage(rows);
  const events = reports._tag === "Failure" ? [] : reports.success.map(({ details }) => details);

  const identify = yield* copiedResponseIds(
    owner,
    events.map((details) => ({ session, details })),
  );

  const { held, unusable } = heldResponses(session, modelResponses(events.map(identify)));

  const holdings = JSON.stringify(
    held.flatMap((response) =>
      heldKeys(response).map((key) => ({ key, at: response.at, output: response.output })),
    ),
  );

  yield* sql`with current as (
      select key,at,output
      from jsonb_to_recordset(${holdings}::jsonb) as r(key text,at timestamptz,output bigint)
    ), saved as (
      select key,at,output from history_responses where owner=${owner} and session=${session}
    ), changed as (
      (table current except table saved) union (table saved except table current)
    ), recounted as (
      update history_sessions s set counted_chain=null
      where s.owner=${owner} and s.session<>${session} and s.session=any(array(
        select holder.session from changed c cross join lateral (
          select r.session from history_responses r where r.owner=${owner} and r.key=c.key offset 0
        ) holder
      ))
    ), released as (
      delete from history_responses where owner=${owner} and session=${session}
        and key not in (select key from current)
    )
    insert into history_responses(owner,session,key,at,output)
    select ${owner},${session}::uuid,key,at,output from changed join current using(key,at,output)
    on conflict(owner,key,session) do update set at=excluded.at,output=excluded.output`;

  yield* sql`delete from history_usage where owner=${owner} and session=${session}`;

  if (reports._tag === "Failure") {
    yield* sql`update history_sessions set counted_chain=null
      where owner=${owner} and session=${session} and counted_chain is not null`;

    return reports.failure;
  }

  const elsewhere = yield* countedElsewhere(owner, [session]);

  const copies = new Set(elsewhere.map(({ key }) => key));

  const branchAt = yield* readBranches(owner, session);

  const byBranch = Map.groupBy(
    held.filter((response) => !responseKeys(response).some((key) => copies.has(key))),
    ({ at }) => branchAt(at),
  );

  for (const [branch, responses] of byBranch) {
    const buckets = totalsBy(responses, bucketStart);

    yield* sql`insert into history_usage
        (owner,session,branch,start,model,speed,prompt_over,
          input,cache_read,cache_write,cache_write_hour,output,reasoning)
      select ${owner},${session}::uuid,${branch}::text,b.*
      from (${usageRows(sql, buckets, sql`timestamptz`)}) b`;
  }

  yield* sql`update history_sessions set counted_chain=chain,usage_unresolved=${unusable.length > 0}
    where owner=${owner} and session=${session}`;

  return null;
});

export class UsageCounter extends Context.Service<
  UsageCounter,
  { readonly countStale: Effect.Effect<void, StorageError> }
>()("fleetfrog/UsageCounter") {
  static readonly layer = Layer.effect(
    UsageCounter,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const notices = yield* ChangeNotices;
      const oneAtATime = yield* Semaphore.make(1);

      const countStale = catchUpSessions({
        isStale: (statement) => statement`counted_chain is distinct from chain`,
        catchUp: (session) => sql.withTransaction(countSession(session)),
      }).pipe(
        Effect.provideService(ChangeNotices, notices),
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.withTracerEnabled(false),
        oneAtATime.withPermits(1),
        Effect.withSpan("UsageCounter.countStale", diagnostic("history")),
      );

      yield* repeatInBackground(countStale, "Usage counting");

      return UsageCounter.of({ countStale });
    }),
  );
}
