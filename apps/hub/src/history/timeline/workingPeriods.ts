import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { eventTime, timestamp } from "./eventTime.ts";
import { ownRuns } from "./placeRuns.ts";
import { readActivity } from "./promptActivity.ts";

import type { StartedTotals } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

type Timed = Pick<StartedTotals[number], "session" | "startedAt" | "activeAt">;
type Working = StartedTotals[number]["working"];

const decodePrompted = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: SessionId,
      events: Schema.Int,
      prompts: Schema.Array(
        Schema.Struct({ ordinal: Schema.Int, at: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
);

const readSeveralPrompts = Effect.fnUntraced(function* (owner: UserId, sessions: readonly Timed[]) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select s.session,s.events,(
      select json_agg(json_build_object('ordinal',e.ordinal,'at',e.details::json->>'at') order by e.ordinal)
      from history_events e where e.owner=s.owner and e.session=s.session and e.prompt
    ) as prompts
    from retained_history_sessions s where s.owner=${owner} and s.prompts>1
      and s.session=any(${sessions.map(({ session }) => session)}::uuid[])`.pipe(
    Effect.flatMap(decodePrompted),
  );
});

function wholePeriod({ startedAt, activeAt }: Timed): Working {
  return startedAt === null || activeAt === null ? null : [{ from: startedAt, to: activeAt }];
}

export const workingPeriods = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly Timed[],
) {
  const prompted = yield* readSeveralPrompts(owner, sessions);

  const startOf = new Map(
    sessions.map(({ session, startedAt }) => [session, eventTime(startedAt)]),
  );

  const runsOf = new Map(
    prompted.map(({ session, events, prompts }) => {
      const startedAt = startOf.get(session) ?? null;
      const asked = prompts.map(({ ordinal, at }) => ({ session, ordinal, at: eventTime(at) }));

      return [session, ownRuns({ session, events, startedAt }, asked, undefined)];
    }),
  );

  const activity = yield* readActivity(owner, [...runsOf.values()].flat());

  return new Map(
    sessions.map((session): [typeof SessionId.Type, Working] => {
      const runs = runsOf.get(session.session);

      if (runs === undefined || session.startedAt === session.activeAt) {
        return [session.session, wholePeriod(session)];
      }

      const started = startOf.get(session.session) ?? 0;

      const periods = runs.flatMap((run) => {
        const { worked, at: to } = activity.get(run) ?? { worked: false, at: null };

        if (!worked || (to !== null && to <= started)) {
          return [];
        }

        const from = run.at === null ? null : Math.max(run.at, started);
        const isMeasured = from !== null && to !== null && from < to;

        return [isMeasured ? { from: timestamp(from), to: timestamp(to) } : null];
      });

      const known = periods.filter((period) => period !== null);

      return [session.session, known.length < periods.length ? null : known];
    }),
  );
});
