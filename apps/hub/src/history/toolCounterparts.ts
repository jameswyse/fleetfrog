import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeCalls = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      count: Schema.Int,
      request: Schema.NullOr(Schema.Int),
      result: Schema.NullOr(Schema.Int),
    }),
  ),
);

interface ToolEvent {
  readonly kind: "call" | "result";
  readonly call: string;
}

export const toolCounterparts = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
  events: readonly ToolEvent[],
) {
  const sql = yield* SqlClient.SqlClient;
  const ids = events.map(({ call }) => call);

  const pairs = ids.length
    ? yield* sql`select details::json->>'call' as id, count(*)::int as count,
    min(ordinal) filter (where kind='call') as request,
    min(ordinal) filter (where kind='result') as result
    from history_events where owner=${owner} and session=${session} and kind in ('call','result')
    and details::json->>'call' in ${sql.in(ids)}
    group by 1`.pipe(Effect.flatMap(decodeCalls))
    : [];

  const calls = new Map(pairs.map((pair) => [pair.id, pair]));

  return ({ kind, call }: ToolEvent): number | "missing" | "ambiguous" => {
    const pair = calls.get(call);

    if (!pair || pair.count === 1) {
      return "missing";
    }

    const { request, result } = pair;

    if (pair.count !== 2 || request === null || result === null || request >= result) {
      return "ambiguous";
    }

    return kind === "call" ? result : request;
  };
});
