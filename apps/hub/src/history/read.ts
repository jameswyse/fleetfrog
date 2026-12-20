import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SearchResults, SessionPage, Usage } from "@fleetfrog/protocol/domain/history";

import { usageTotals } from "./events.ts";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeHits = Schema.decodeUnknownEffect(SearchResults.fields.hits);
const decodeSessions = Schema.decodeUnknownEffect(Schema.Array(SessionPage.fields.session));
const decodePage = Schema.decodeUnknownEffect(SessionPage.fields.events);

const decodeUsage = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ details: Schema.fromJsonString(Usage) })),
);

export const readHistory = Effect.fnUntraced(function* (owner: UserId, input: HistoryRead) {
  const sql = yield* SqlClient.SqlClient;

  if (input._tag === "Search") {
    const needle = input.text;
    const literal = "%" + needle.replace(/[\\%_]/g, "\\$&") + "%";
    const project = input.project ? sql`and s.project=${input.project}` : sql``;
    const before = input.before ? sql`and e.id<${input.before}::bigint` : sql``;

    const hits = yield* sql`select e.id::text,s.project,e.session,e.ordinal,e.kind,
     substring(e.body from greatest(1,strpos(e.body,${needle})-80) for length(${needle}::text)+160) as snippet,
     s.events<s.target as incomplete
     from history_events e join history_sessions s using(owner,session)
     where e.owner=${owner} and not s.purged ${project} ${before} and e.body like ${literal}
     order by e.id desc limit 51`.pipe(Effect.flatMap(decodeHits));

    return { hits: hits.slice(0, 50), before: hits.length > 50 ? hits[49]?.id : null };
  }

  const [session] = yield* sql`select project,source,machine,events,events<target as incomplete
   from history_sessions where owner=${owner} and session=${input.session}
   and not purged for share`.pipe(Effect.flatMap(decodeSessions));

  if (!session) {
    return null;
  }

  const usage = yield* sql`select details from history_events where owner=${owner}
   and session=${input.session} and kind='usage' order by ordinal`.pipe(
    Effect.flatMap(decodeUsage),
  );

  const events = yield* sql`select ordinal, details::jsonb ||
   case when body is null then '{}'::jsonb else jsonb_build_object('body',body) end as event
   from (select ordinal,body,details,coalesce(sum(octet_length(body)) over (order by ordinal rows between unbounded preceding and 1 preceding),0) as preceding_bytes
   from history_events where owner=${owner} and session=${input.session}
   and ordinal>=${input.from ?? 0} order by ordinal limit 50) page
   where preceding_bytes<4194304 order by ordinal`.pipe(Effect.flatMap(decodePage));

  const next = (input.from ?? 0) + events.length;

  return {
    session,
    events,
    usage: usageTotals(usage.map((row) => row.details)),
    from: next < session.events ? next : null,
  };
});
