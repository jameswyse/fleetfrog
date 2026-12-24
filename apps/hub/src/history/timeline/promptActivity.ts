import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { belongsToPrompt } from "../usageFormats.ts";
import { eventTime, offsetFrom } from "./eventTime.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { Run } from "./placeRuns.ts";

type RunEvents = Pick<Run, "session" | "from" | "to">;

export interface PromptActivity {
  readonly at: number | null;
  readonly worked: boolean;
  readonly acted: boolean;
}

const decodeActivity = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      at: Schema.NullOr(Schema.String),
      worked: Schema.Boolean,
      acted: Schema.Boolean,
    }),
  ),
);

export const readActivity = Effect.fnUntraced(function* <Placed extends RunEvents>(
  owner: UserId,
  runs: readonly Placed[],
) {
  const sql = yield* SqlClient.SqlClient;
  const spans = JSON.stringify(runs.map(({ session, from, to }) => ({ session, from, to })));

  const activity = yield* sql`select a.at,a.worked,a.acted
    from jsonb_array_elements(${spans}::jsonb) with ordinality r(span,position)
    left join retained_history_sessions s
      on s.owner=${owner} and s.session=(r.span->>'session')::uuid
    cross join lateral (
      select max(at) filter (where at like '____-__-__T__:__:__%Z') as at,
        coalesce(bool_or(kind<>'result'),false) as worked,
        coalesce(bool_or(kind in ('assistant','call')),false) as acted
      from (
        select e.kind,e.details::json->>'at' as at from history_events e
        where e.owner=s.owner and e.session=s.session
          and e.ordinal>=(r.span->>'from')::integer and e.ordinal<(r.span->>'to')::integer
          and e.kind in ('assistant','call','result','usage') and ${belongsToPrompt(sql)}
        offset 0
      ) recorded
    ) a order by r.position`.pipe(Effect.flatMap(decodeActivity));

  return new Map(
    Array.zip(runs, activity).map(([run, { at, ...did }]): [Placed, PromptActivity] => [
      run,
      { at: eventTime(at), ...did },
    ]),
  );
});

export function timeTaken(from: number | null, until: number | null) {
  return from === until ? null : offsetFrom(from, until);
}

export function workingTime({ at }: Pick<Run, "at">, activity: PromptActivity | undefined) {
  return activity?.worked ? timeTaken(at, activity.at) : 0;
}
