import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId, Speed, TokenCounts } from "@fleetfrog/protocol/domain/history";

import { belongsToPrompt } from "../usageFormats.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { FamilySession, PromptEvent } from "./placeRuns.ts";

const Bucket = Schema.Struct({
  ...TokenCounts.fields,
  model: Schema.NullOr(Schema.String),
  speed: Schema.NullOr(Speed),
  promptOver: Schema.Int,
  cacheWriteHour: Schema.Int,
});

const decodeUsage = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ session: SessionId, end: Schema.Int, buckets: Schema.Array(Bucket) }),
  ),
);

export const readSinglePromptUsage = Effect.fnUntraced(function* (
  owner: UserId,
  subagents: readonly FamilySession[],
  prompts: ReadonlyMap<FamilySession["session"], readonly PromptEvent[]>,
) {
  const candidates = subagents.flatMap(({ session, events }) => {
    const [prompt, second] = prompts.get(session) ?? [];

    return prompt && prompt.at !== null && !second
      ? [{ session, events, start: prompt.at, first: prompt.ordinal }]
      : [];
  });

  if (candidates.length === 0) {
    return [];
  }

  const sql = yield* SqlClient.SqlClient;
  const ids = candidates.map(({ session }) => session);

  return yield* sql`with shared as (
      select distinct r.session from history_responses r
      where r.owner=${owner} and r.session=any(${ids}::uuid[]) and exists (
        select 1 from history_responses o where o.owner=r.owner and o.key=r.key and o.session<>r.session
      )
    ), eligible as materialized (
      select s.session,c.start+s.worked as finished
      from retained_history_sessions s join history_sessions h using(owner,session)
      join jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb)
        as c(session uuid,events integer,start bigint,first integer) on c.session=s.session
      where s.owner=${owner} and s.counted and not s.usage_unresolved
        and h.read_events=s.events and s.events=c.events and s.worked>0 and s.prompts=1
        and s.session not in (select session from shared)
        and not exists (
          select 1 from history_events e where e.owner=s.owner and e.session=s.session
            and e.ordinal<c.first and e.kind in ('assistant','call','result','usage') offset 0
        )
        and not exists (
          select 1 from history_events e where e.owner=s.owner and e.session=s.session
            and e.kind='usage' and not ${belongsToPrompt(sql)} offset 0
        )
    )
    select u.session,eligible.finished::double precision as "end",
      json_agg(json_build_object('model',u.model,'speed',u.speed,'promptOver',u.prompt_over,
        'input',u.input,'cacheRead',u.cache_read,'cacheWrite',u.cache_write,
        'cacheWriteHour',u.cache_write_hour,'output',u.output,'reasoning',u.reasoning)) as buckets
    from history_usage u join eligible using(session)
    where u.owner=${owner} group by u.session,eligible.finished`.pipe(Effect.flatMap(decodeUsage));
});
