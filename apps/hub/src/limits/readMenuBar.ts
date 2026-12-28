import { Array, Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { isOldReading, paceWhenRead } from "@fleetfrog/protocol/domain/limits";
import { limitWindowName } from "@fleetfrog/protocol/domain/limitWindowName";
import { isSignInOn, UserId } from "@fleetfrog/protocol/domain/user";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAddresses } from "../dashboard/dashboardAddresses.ts";
import { askForLimits, readLimits } from "./machineLimits.ts";

import type { MenuBarReading } from "@fleetfrog/protocol/agent/menuBar";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { OnlineMachines } from "./machineLimits.ts";

const decodeOwners = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: UserId, sharesSessions: Schema.Boolean })),
);

const findOwner = Effect.fnUntraced(function* (machine: MachineId) {
  const auth = yield* AuthSettingsStore;

  if (!isSignInOn(yield* auth.methods)) {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;

  const [row] = yield* sql`select owner,has_sessions as "sharesSessions" from machines
    where id=${machine} and owner is not null`.pipe(Effect.flatMap(decodeOwners));

  return row ?? null;
});

export const readMenuBar = Effect.fnUntraced(
  function* ({
    machine,
    refresh,
    online,
  }: {
    readonly machine: MachineId;
    readonly refresh: boolean;
    readonly online: OnlineMachines;
  }) {
    const found = yield* findOwner(machine);
    const addresses = yield* DashboardAddresses;
    const dashboard = yield* addresses.lastUsedBy(found?.owner ?? null);

    if (!found?.sharesSessions) {
      return { asked: [], reading: { dashboard, limits: [] } };
    }

    const { owner } = found;
    const now = yield* Clock.currentTimeMillis;
    const asked = refresh ? yield* askForLimits(owner, online) : [];
    const accounts = yield* readLimits(owner, online);

    const limits = accounts.flatMap(
      ({ tool, plan, readAt, windows, check }): MenuBarReading["limits"][number][] =>
        Array.isReadonlyArrayNonEmpty(windows)
          ? [
              {
                tool,
                plan,
                readAt,
                windows: Array.map(windows, (window) => ({
                  name: limitWindowName(window),
                  usedPercent: window.usedPercent,
                  resetsAt: window.resetsAt,
                  pace:
                    (check === "ready" || check === "reading") &&
                    !isOldReading({ tool, readAt }, now)
                      ? paceWhenRead(window, readAt, now)
                      : null,
                })),
              },
            ]
          : [],
    );

    return { asked, reading: { dashboard, limits } };
  },
  (reading) => SqlClient.SqlClient.use((sql) => sql.withTransaction(reading)),
);
