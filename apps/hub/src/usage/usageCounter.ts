import { Cause, Context, Effect, Layer, Schedule, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId, Usage } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { lockHistory } from "../history/lockHistory.ts";
import { readTime } from "../history/sessionSummary.ts";
import { diagnostic } from "../hubTracing.ts";
import {
  isStorageError,
  logStorageFailure,
  type StorageError,
} from "../persistence/storageFailure.ts";
import { isDatabaseUnavailable } from "../persistence/watchDatabase.ts";
import { modelResponses, type ModelResponse } from "./modelResponses.ts";
import { totalsBy, usageRows } from "./usageTotals.ts";

const decodeStale = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: UserId, session: SessionId })),
);

const decodeUsage = Schema.decodeUnknownResult(
  Schema.Array(Schema.Struct({ details: Schema.fromJsonString(Usage) })),
);

const decodeCopies = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, key: Schema.String })),
);

type StaleSession = Effect.Success<ReturnType<typeof decodeStale>>[number];

export interface HeldResponse extends ModelResponse {
  readonly key: string;
  readonly at: string;
}

const sessionsPerRead = 100;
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
  const { held, unusable } = heldResponses(session, modelResponses(events));
  const holdings = JSON.stringify(held.map(({ key, at, output }) => ({ key, at, output })));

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

  const buckets = totalsBy(
    held.filter(({ key }) => !copies.has(key)),
    bucketStart,
  );

  yield* sql`insert into history_usage
      (owner,session,start,model,speed,prompt_over,
        input,cache_read,cache_write,cache_write_hour,output,reasoning)
    select ${owner},${session}::uuid,b.* from (${usageRows(sql, buckets, sql`timestamptz`)}) b`;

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
      const oneAtATime = yield* Semaphore.make(1);
      let previousFailures = new Map<string, StaleSession>();

      const countStale = Effect.gen(function* () {
        const failed = new Map<string, StaleSession>();
        let sqlFailure: StorageError | undefined;

        for (;;) {
          const stale = yield* sql`select owner,session from history_sessions
            where counted_chain is distinct from chain
              and (owner,session) not in (
                select owner,session from jsonb_to_recordset(${JSON.stringify([...failed.values()])}::jsonb)
                  as skipped(owner text,session uuid)
              )
            limit ${sessionsPerRead}`.pipe(Effect.flatMap(decodeStale));

          if (stale.length === 0) {
            previousFailures = failed;

            return yield* sqlFailure ?? Effect.void;
          }

          for (const item of stale) {
            const error = yield* sql
              .withTransaction(countSession(item))
              .pipe(Effect.catch(Effect.succeed));

            if (!error) {
              continue;
            }

            if (error._tag === "SqlError") {
              if (isDatabaseUnavailable(error)) {
                return yield* error;
              }

              sqlFailure = error;
            }

            const key = `${error._tag}/${item.session}/${item.owner}`;
            failed.set(key, item);

            if (!previousFailures.has(key)) {
              yield* logStorageFailure(error).pipe(Effect.annotateLogs({ session: item.session }));
            }
          }
        }
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.withTracerEnabled(false),
        oneAtATime.withPermits(1),
        Effect.withSpan("UsageCounter.countStale", diagnostic("history")),
      );

      yield* countStale.pipe(
        Effect.catch(logStorageFailure),
        Effect.catchCauseIf(
          (cause) =>
            cause.reasons.every(
              (reason) => Cause.isDieReason(reason) && isStorageError(reason.defect),
            ),
          () => Effect.logError("Usage counting failed during a database transaction."),
        ),
        Effect.repeat(Schedule.spaced("2 seconds")),
        Effect.forkScoped,
      );

      return UsageCounter.of({ countStale });
    }),
  );
}
