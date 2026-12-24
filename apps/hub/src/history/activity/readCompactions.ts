import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Compaction, SessionId } from "@fleetfrog/protocol/domain/history";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeCompactions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, event: Schema.Int, compaction: Compaction })),
);

export const readCompactions = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly (typeof SessionId.Type)[],
) {
  const sql = yield* SqlClient.SqlClient;

  const compactions = Array.isReadonlyArrayNonEmpty(sessions)
    ? yield* sql`select session,event,details as compaction from history_activity
        where owner=${owner} and ${sql.in("session", sessions)} and source='log'
          and kind='compaction' and event is not null`.pipe(Effect.flatMap(decodeCompactions))
    : [];

  return new Map(
    [...Map.groupBy(compactions, ({ session }) => session)].map(([session, placed]) => [
      session,
      new Map(placed.map(({ event, compaction }) => [event, compaction])),
    ]),
  );
});
