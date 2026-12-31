import { Array, DateTime, Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { isOldReading, paceWhenRead } from "@fleetfrog/protocol/domain/limits";
import { isSignInOn, Role, UserId } from "@fleetfrog/protocol/domain/user";

import { Alerts } from "../alerts/alerts.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAddresses } from "../dashboard/dashboardAddresses.ts";
import { sharesSessions } from "../machines/machineFeatures.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { readLatestResets } from "./limitResets.ts";
import { askForLimits, readMenuAccounts } from "./machineLimits.ts";

import type { MenuBarReading } from "@fleetfrog/protocol/agent/menuBar";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { OnlineMachines } from "./machineLimits.ts";

const decodeOwners = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: UserId, role: Role, sharesSessions: Schema.Boolean })),
);

const findOwner = Effect.fnUntraced(function* (machine: MachineId) {
  const auth = yield* AuthSettingsStore;

  if (!isSignInOn(yield* auth.methods)) {
    return null;
  }

  const sql = yield* SqlClient.SqlClient;

  const [row] =
    yield* sql`select owner,role,${sharesSessions(sql, "machines")} as "sharesSessions" from machines
    join users on users.id=machines.owner where machines.id=${machine}`.pipe(
      Effect.flatMap(decodeOwners),
    );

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

    const linked = yield* (yield* MachineStore).linkedTo(machine);

    const linkedMachines = linked.map(machineLabel).toSorted((a, b) => a.localeCompare(b));

    if (!found?.sharesSessions) {
      return {
        asked: [],
        reading: { dashboard, alerts: [], resets: [], limits: [], linkedMachines },
      };
    }

    const { owner, role } = found;
    const active = yield* (yield* Alerts).current({ role, signedIn: true });
    const alerts = active.map(Struct.pick(["id", "title", "detail", "path"]));
    const at = yield* DateTime.now;
    const now = DateTime.toEpochMillis(at);
    const asked = refresh ? yield* askForLimits(owner, online) : [];
    const accounts = yield* readMenuAccounts(owner, online, at);
    const resets = (yield* readLatestResets(owner, at, accounts)).map(Struct.omit(["expiresAt"]));

    const limits = accounts.map(
      ({ tool, plan, readAt, windows, check }): MenuBarReading["limits"][number] => ({
        tool,
        plan,
        readAt,
        checking: check === "reading",
        windows: Array.map(windows, (window) => ({
          minutes: window.minutes,
          model: window.name,
          usedPercent: window.usedPercent,
          resetsAt: window.resetsAt,
          pace:
            (check === "ready" || check === "reading") && !isOldReading({ tool, readAt }, now)
              ? paceWhenRead(window, readAt, now)
              : null,
        })),
      }),
    );

    return { asked, reading: { dashboard, alerts, resets, limits, linkedMachines } };
  },
  (reading) => SqlClient.SqlClient.use((sql) => sql.withTransaction(reading)),
);
