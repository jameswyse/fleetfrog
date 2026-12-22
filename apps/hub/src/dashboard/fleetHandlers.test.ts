import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { assert, test } from "ubqtest";

import { FleetRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo, sampleUsage } from "../demo/demoWorld.ts";
import { HubServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { FleetHandlers } from "./fleetHandlers.ts";

const dashboard = Layer.merge(FleetHandlers, DashboardAuthenticationLive).pipe(
  Layer.provideMerge(HubServices),
  Layer.provide(testHubConfig({ demo: true })),
);

test(
  "a signed-in user can read machine history but cannot rename a machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const sessions = yield* DashboardSessions;
      const client = yield* RpcTest.makeClient(FleetRpcs);

      const user = yield* users.create({
        email: Email.make("viewer@example.test"),
        displayName: "Viewer",
        role: "user",
        passwordHash: null,
      });

      yield* auth.update((settings) => ({ ...settings, passwords: true }));
      const headers = { cookie: "fleetfrog_session=" + (yield* sessions.start(user.id)) };
      const machineId = MachineId.make(randomUUID());
      const machines = yield* MachineStore;
      const now = yield* DateTime.now;
      const [spec] = demoMachines;
      assert(spec);
      yield* machines.create({
        id: machineId,
        owner: null,
        tokenHash: machineId,
        info: machineInfo(spec, now, "1.0.0"),
        discoveryRoots: [],
        pairedAt: now,
      });
      yield* machines.recordUsage({
        machineId,
        usage: { ...sampleUsage(spec, now), cpuUsedShare: 0.5 },
      });

      const rename = client.RenameMachine({ machineId, customName: "Office" }, { headers });
      assert.equal((yield* Effect.flip(rename))._tag, "Forbidden");

      const history = yield* client.ReadMachineReadings({ machineId, range: "hour" }, { headers });
      assert.deepEqual(
        history.readings.map(({ cpu }) => cpu),
        [0.5],
      );
    }).pipe(Effect.provide(dashboard)),
  ),
);
