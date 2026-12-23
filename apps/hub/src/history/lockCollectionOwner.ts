import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { isSignInOn, UserId } from "@fleetfrog/protocol/domain/user";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const decodeOwner = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

export const lockCollectionOwner = Effect.fnUntraced(function* (
  machine: MachineId,
  tool: HistoryTool,
) {
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* AuthSettingsStore;

  yield* sql`lock table settings in share mode`;

  if (!isSignInOn(yield* auth.methods)) {
    return null;
  }

  yield* sql`select id from users where id=(select owner from machines where id=${machine}) for share`;

  const [row] = yield* sql`select m.owner from machines m cross join history_access a
    where m.id=${machine} and m.owner is not null and not ${tool}=any(m.uncollected_tools)
      and not a.quarantined for share`.pipe(Effect.flatMap(decodeOwner));

  return row?.owner ?? null;
});
