import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

interface Edit {
  readonly session: string;
  readonly event: number | null;
  readonly call: string | null;
}

const decodeSteps = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: Schema.String, call: Schema.String, ordinal: Schema.Int })),
);

const nameOf = (session: string, call: string) => `${session} ${call}`;

export const findSteps = Effect.fnUntraced(function* (owner: UserId, edits: readonly Edit[]) {
  const sql = yield* SqlClient.SqlClient;

  const calls = edits.flatMap(({ session, event, call }) =>
    event === null && call !== null ? [{ session, call }] : [],
  );

  const steps =
    calls.length === 0
      ? []
      : yield* sql`select c.session,c.call,e.ordinal
          from (select distinct session,call
            from jsonb_to_recordset(${JSON.stringify(calls)}::jsonb) as c(session uuid,call text)) c
          cross join lateral (
            select min(ordinal) as ordinal from history_events
            where owner=${owner} and session=c.session and kind='call'
              and details::json->>'call'=c.call
          ) e
          where e.ordinal is not null`.pipe(Effect.flatMap(decodeSteps));

  const ordinals = new Map(
    steps.map(({ session, call, ordinal }) => [nameOf(session, call), ordinal]),
  );

  return ({ session, event, call }: Edit) =>
    event ?? (call === null ? null : (ordinals.get(nameOf(session, call)) ?? null));
});
