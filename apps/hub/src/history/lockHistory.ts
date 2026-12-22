import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const lockHistory = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`select pg_advisory_xact_lock(hashtextextended(${`history:${owner}`},0))`;
});
