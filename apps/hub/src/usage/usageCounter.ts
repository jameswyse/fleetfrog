import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId, Usage } from "@fleetfrog/protocol/domain/history";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { catchUpSessions, type StaleSession } from "../history/catchUpSessions.ts";
import { lockHistory } from "../history/lockHistory.ts";
import { readTime } from "../history/sessionSummary.ts";
import { diagnostic, traceDatabase } from "../hubTracing.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import {
  codexId,
  codexTurnKey,
  modelResponses,
  peerBreakdown,
  type ModelResponse,
} from "./modelResponses.ts";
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

export function responseKeys({ key, copyKey }: HeldResponse) {
  return copyKey && copyKey !== key ? [key, copyKey] : [key];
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

const claudeParents = Effect.fnUntraced(function* (
  owner: UserId,
  reports: readonly RecordedUsage[],
) {
  const sessions = new Set(
    reports.flatMap(({ details, session }) => (details.claude ? [session] : [])),
  );

  const result = new Map<string, { session: string; parent: Usage[] }>();

  if (!sessions.size) {
    return result;
  }

  const sql = yield* SqlClient.SqlClient;

  const children = yield* sql`select session,parent from history_sessions
    where owner=${owner} and session=any(${[...sessions]}::uuid[]) and source_tool='claude-code' and subagent is not null and parent is not null`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ session: SessionId, parent: SessionId })),
      ),
    ),
  );

  if (!children.length) {
    return result;
  }

  const messages = new Set(
    reports.flatMap(({ details }) => (details.claude?.message ? [details.claude.message] : [])),
  );

  const rows =
    yield* sql`select e.session,e.details from history_events e join history_sessions s using(owner,session)
    where e.owner=${owner} and e.session=any(${[...new Set(children.map((child) => child.parent))]}::uuid[])
      and e.kind='usage' and e.ordinal<s.events
      and e.details::json->'claude'->>'message'=any(${[...messages]}::text[])
      order by e.session,e.ordinal`;

  const parents = decodePeerReports(rows);

  if (parents._tag === "Success") {
    const groups = Map.groupBy(parents.success, ({ session }) => session);

    for (const { session, parent } of children) {
      result.set(session, {
        session: parent,
        parent: (groups.get(parent) ?? []).map(({ details }) => details),
      });
    }
  }

  return result;
});

export const recordedResponses = Effect.fnUntraced(function* (
  owner: UserId,
  reports: readonly RecordedUsage[],
) {
  const sessions = Map.groupBy(reports, ({ session }) => session);
  const parents = yield* claudeParents(owner, reports);
  const counted = new Map<typeof SessionId.Type, ReturnType<typeof modelResponses>>();
  const missing: { session: string; key: string }[] = [];

  for (const [session, rows] of sessions) {
    const local = modelResponses(
      rows.map(({ details }) => details),
      undefined,
      parents.get(session) ?? { session, parent: undefined },
    );

    counted.set(session, local);

    for (const {
      copyKey,
      gapEnd,
      key,
      reports: [index],
    } of local.responses) {
      const report = rows[index ?? -1]?.details;

      if (gapEnd) {
        missing.push({ session, key: gapEnd });
      } else if (key && !copyKey && report?.last && key === codexTurnKey(report)) {
        missing.push({ session, key });
      }
    }
  }

  if (!missing.length) {
    return counted;
  }

  const sql = yield* SqlClient.SqlClient;

  const copies = yield* sql`with peers as (
    select distinct r.session from jsonb_to_recordset(${JSON.stringify(missing)}::jsonb) m(session uuid,key text)
    join history_responses r on r.owner=${owner} and r.key in (m.key,'reported/'||m.key) and r.session<>m.session
  )
  select e.session,e.details from peers p join history_events e using(session)
  join history_sessions s on s.owner=e.owner and s.session=e.session
  where e.owner=${owner} and e.kind='usage' and e.ordinal<s.events
  order by e.session,e.ordinal`;

  const parsed = decodePeerReports(copies);

  if (parsed._tag === "Failure" || !parsed.success.length) {
    return counted;
  }

  const ids = new Map<string, string | null>();

  for (const [{ responseId }, key] of legacyReports(parsed.success)) {
    if (responseId) {
      ids.set(key, ids.has(key) && ids.get(key) !== responseId ? null : responseId);
    }
  }

  const keys = legacyReports(reports);

  const explained = peerBreakdown(
    [...Map.groupBy(parsed.success, ({ session }) => session).values()].map((rows) =>
      rows.map(({ details }) => details),
    ),
  );

  for (const [session, rows] of sessions) {
    const identified = rows.map(({ details }) => {
      const key = keys.get(details);
      const responseId = key && ids.get(key);

      return responseId && !details.responseId ? { ...details, responseId } : details;
    });

    counted.set(session, modelResponses(identified, explained));
  }

  return counted;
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
        join history_sessions s on s.owner=o.owner and s.session=o.session
        where o.owner=r.owner and o.key=r.key and o.session<>r.session
          and case when s.source_tool='claude-code'
            then (-o.output,o.progress,o.at,o.session)<(-r.output,r.progress,r.at,r.session)
            else (o.at,-o.output,o.session)<(r.at,-r.output,r.session) end
        offset 0
      )`.pipe(Effect.flatMap(decodeCopies));
});

const countSession = Effect.fnUntraced(function* ({ owner, session }: StaleSession) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockHistory(owner);

  const [recording] =
    yield* sql`select source_tool from history_sessions where owner=${owner} and session=${session} for update`;

  const rows = yield* sql`select e.details from history_events e
    join history_sessions s using(owner,session)
    where e.owner=${owner} and e.session=${session} and e.kind='usage' and e.ordinal<s.events
    order by e.ordinal`;

  const reports = decodeUsage(rows);
  const events = reports._tag === "Failure" ? [] : reports.success.map(({ details }) => details);

  const counted = yield* recordedResponses(
    owner,
    events.map((details) => ({ session, details })),
  );

  const { held, unusable } = heldResponses(session, counted.get(session) ?? modelResponses([]));

  const reported = new Set<string>();
  const link = (turn: string, id: string) => `link/${JSON.stringify([turn, id])}`;

  for (const event of events) {
    const turn = codexTurnKey(event);
    const id = codexId(event);

    if (turn && event.last) {
      reported.add(turn);
    }

    if (id) {
      reported.add(id);

      if (turn) {
        reported.add(link(turn, id));
      }
    }
  }

  const keys = held.flatMap((response) => {
    if (response.copyKey) {
      reported.delete(link(response.key, response.copyKey));
    }

    return responseKeys(response).map((key) => {
      reported.delete(key);

      return {
        key,
        at: response.at,
        output: response.output,
        progress: response.reports.every(
          (index) => events[index]?.background && events[index].claude,
        ),
        alias: key === response.copyKey ? response.key : null,
      };
    });
  });

  const first = held[0];

  if (first) {
    for (const key of reported) {
      keys.push({ key: `reported/${key}`, at: first.at, output: 0, alias: null, progress: false });
    }
  }

  const holdings = JSON.stringify(keys);

  yield* sql`with holdings as (
      select * from jsonb_to_recordset(${holdings}::jsonb) as r(key text,at timestamptz,output bigint,alias text,progress boolean)
    ), current as (
      select key,at,output,progress from holdings
    ), saved as (
      select key,at,output,progress from history_responses where owner=${owner} and session=${session}
    ), changed as (
      (table current except table saved) union (table saved except table current)
    ), changed_keys as (
      select key from changed
      union select alias from holdings join changed using(key) where alias is not null
      union select substr(key,length('reported/link/')+1)::json->>0 from changed where key like 'reported/link/%'
    ), affected as (
      select key from changed_keys
      union select 'reported/' || key from changed_keys where key like '[%'
      union select substr(key,length('reported/')+1) from changed_keys where key like 'reported/%'
    ), recounted as (
      update history_sessions s set counted_chain=null
      where s.owner=${owner} and s.session<>${session} and s.session=any(array(
        select holder.session from affected c cross join lateral (
          select r.session from history_responses r where r.owner=${owner} and r.key=c.key offset 0
        ) holder
        ${
          recording?.source_tool === "claude-code"
            ? sql`union select child.session from history_sessions child
          where child.owner=${owner} and child.parent=${session} and child.source_tool='claude-code'
            and child.subagent is not null and exists(
              select 1 from history_events e where e.owner=child.owner and e.session=child.session
                and e.kind='usage' and e.ordinal<child.events
                and e.details::json->'claude'->>'message'=any(array(
                  select key::json->>0 from changed where key like '[%'
                ))
            )`
            : sql``
        }
      ))
    ), released as (
      delete from history_responses where owner=${owner} and session=${session}
        and key not in (select key from current)
    )
    insert into history_responses(owner,session,key,at,output,progress)
    select ${owner},${session}::uuid,key,at,output,progress from changed join current using(key,at,output,progress)
    on conflict(owner,key,session) do update set at=excluded.at,output=excluded.output,progress=excluded.progress`;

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
    const byCache = Map.groupBy(
      responses,
      (response) => recording?.source_tool === "deepseek" || response.cacheRead !== null,
    );

    for (const [cacheReported, entries] of byCache) {
      const buckets = totalsBy(entries, bucketStart);

      yield* sql`insert into history_usage
          (owner,session,branch,cache_reported,start,model,speed,prompt_over,
            input,cache_read,cache_write,cache_write_hour,output,reasoning)
        select ${owner},${session}::uuid,${branch}::text,${cacheReported},b.*
        from (${usageRows(sql, buckets, sql`timestamptz`)}) b`;
    }
  }

  yield* sql`update history_sessions set counted_chain=chain,usage_unresolved=${unusable.length > 0}
    where owner=${owner} and session=${session}`;

  return null;
});

const sessionsPerBatch = 200;

export const markCodexCopies = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;

  const next = yield* sql`with cursor as (
    delete from pending_codex_counts returning owner,session
  ), batch as materialized (
    select h.owner,h.session,h.source_tool,h.events from cursor p cross join lateral (
      select * from history_sessions where (owner,session)>=(p.owner,p.session)
      order by owner,session limit ${sessionsPerBatch + 1}
    ) h
  ), marked as (
    update history_sessions s set counted_chain=null,calls_prepared_from=null
    from (select * from batch order by owner,session limit ${sessionsPerBatch}) b
    where s.owner=b.owner and s.session=b.session and (s.counted_chain is not null or s.calls_prepared_from is not null)
      and not s.purged and coalesce(b.source_tool,'codex')='codex'
      and exists(select 1 from history_events e where e.owner=b.owner and e.session=b.session
        and e.ordinal<b.events and e.kind='usage' and e.details::json->>'responseId' is not null)
  )
  insert into pending_codex_counts select owner,session from batch order by owner,session offset ${sessionsPerBatch}
  returning session`;

  return next.length > 0;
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
        traceDatabase,
        oneAtATime.withPermits(1),
        Effect.withSpan("UsageCounter.countStale", diagnostic("history")),
      );

      let pending = true;

      const count = Effect.gen(function* () {
        if (pending) {
          pending = yield* markCodexCopies();
        }

        yield* countStale;
      });

      yield* repeatInBackground(count, "Usage counting");

      return UsageCounter.of({ countStale });
    }),
  );
}
