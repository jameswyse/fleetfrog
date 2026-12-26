import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { eventTime } from "./timeline/eventTime.ts";
import { ownRuns } from "./timeline/placeRuns.ts";
import { readActivity, workingTime } from "./timeline/promptActivity.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodePrompts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ session: SessionId, ordinal: Schema.Int, at: Schema.NullOr(Schema.String) }),
  ),
);

interface UnreadSession {
  readonly session: typeof SessionId.Type;
  readonly read: number;
  readonly events: number;
  readonly startedAt: number | null;
}

export const measuredRuns = Effect.fnUntraced(function* (
  owner: UserId,
  unread: readonly UnreadSession[],
) {
  const sql = yield* SqlClient.SqlClient;

  const prompts = yield* sql`select r.session,e.ordinal,e.details::json->>'at' as at
    from jsonb_to_recordset(${JSON.stringify(unread)}::jsonb)
      as r(session uuid,read integer,events integer)
    cross join lateral (
      select coalesce(max(ordinal),0) as ordinal from history_events
      where owner=${owner} and session=r.session and prompt and ordinal<r.read
    ) underway
    join history_events e on e.owner=${owner} and e.session=r.session and e.prompt
      and e.ordinal>=underway.ordinal and e.ordinal<r.events
    order by r.session,e.ordinal`.pipe(Effect.flatMap(decodePrompts));

  const promptsOf = Map.groupBy(prompts, ({ session }) => session);

  const changed = unread.map(({ read, ...session }) => {
    const asked = (promptsOf.get(session.session) ?? []).map((prompt) => ({
      ...prompt,
      at: eventTime(prompt.at),
    }));

    const [opening, ...later] = ownRuns(session, asked, undefined);
    const resumed = asked[0] !== undefined && asked[0].ordinal < read;
    const runs = resumed ? later : [opening, ...later];
    const [underway] = runs;

    return {
      session: session.session,
      runs,
      counted: read === 0 || underway === undefined ? null : { ...underway, to: read },
    };
  });

  const activity = yield* readActivity(
    owner,
    changed.flatMap(({ runs, counted }) => (counted === null ? runs : [counted, ...runs])),
  );

  return { changed, activity };
});

export const addedWorkingTime = Effect.fnUntraced(function* (
  owner: UserId,
  unread: readonly UnreadSession[],
) {
  const { changed, activity } = yield* measuredRuns(owner, unread);

  return new Map(
    changed.map(({ session, runs, counted }) => [
      session,
      runs.reduce((sum, run) => sum + (workingTime(run, activity.get(run)) ?? 0), 0) -
        (counted === null ? 0 : (workingTime(counted, activity.get(counted)) ?? 0)),
    ]),
  );
});
