import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Usage } from "@fleetfrog/protocol/domain/history";

import { reconcileUsage } from "./reconcileUsage.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeUsage = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ details: Schema.fromJsonString(Usage) })),
);

export const sessionUsage = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const observations = yield* sql`select details from history_events where owner=${owner}
   and session=${session} and kind='usage' order by ordinal`.pipe(Effect.flatMap(decodeUsage));

  return reconcileUsage(observations.map((row) => row.details));
});
