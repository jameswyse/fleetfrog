import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { isSignInOn, UserId } from "@fleetfrog/protocol/domain/user";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { sharesSessions } from "../machines/machineFeatures.ts";
import { lockHistory } from "./lockHistory.ts";

import type { Statement } from "effect/sql";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const decodeOwner = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

export const lockCollectionOwner = Effect.fnUntraced(function* (
  machine: MachineId,
  tool: HistoryTool,
  lock: "limits" | { readonly scope: "history" | "session"; readonly rows: Statement.Fragment },
) {
  const sql = yield* SqlClient.SqlClient;
  const auth = yield* AuthSettingsStore;

  yield* sql`lock table settings in share mode`;

  if (!isSignInOn(yield* auth.methods)) {
    return null;
  }

  const collecting = sql`m.id=${machine} and ${sharesSessions(sql, "m")} and not ${tool}=any(m.uncollected_tools)`;

  const [user] = yield* sql`select u.id as owner from users u join machines m on m.owner=u.id
    where ${collecting} for share of u`.pipe(Effect.flatMap(decodeOwner));

  if (!user) {
    return null;
  }

  const { owner } = user;

  if (lock !== "limits") {
    if (lock.scope === "history") {
      yield* lockHistory(owner);
    }

    yield* sql`select 1 from history_sessions h
      where h.owner=${owner} and not h.purged and ${lock.rows}
      order by h.session for update`;
  }

  const [paired] = yield* sql`select 1 from machines m
    where ${collecting} and m.owner=${owner} for share`;

  return paired ? owner : null;
});
