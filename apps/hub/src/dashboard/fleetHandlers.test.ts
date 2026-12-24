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
import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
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

const signIn = Effect.fnUntraced(function* (role: "admin" | "user") {
  const users = yield* UserStore;
  const auth = yield* AuthSettingsStore;
  const sessions = yield* DashboardSessions;

  const user = yield* users.create({
    email: Email.make(role + "@example.test"),
    displayName: role,
    role,
    passwordHash: null,
  });

  yield* auth.update((settings) => ({ ...settings, passwords: true }));

  return { headers: { cookie: "fleetfrog_session=" + (yield* sessions.start(user.id)) } };
});

const addMachine = Effect.gen(function* () {
  const machineId = MachineId.make(randomUUID());
  const now = yield* DateTime.now;
  const [spec] = demoMachines;
  assert(spec);

  yield* MachineStore.use((machines) =>
    machines.create({
      id: machineId,
      owner: null,
      purpose: null,
      features: { repositories: true, sessions: true },
      tokenHash: machineId,
      info: machineInfo(spec, now, "1.0.0"),
      discoveryRoots: ["~/Code"],
      pairedAt: now,
    }),
  );

  return { machineId, spec, now };
});

test(
  "a signed-in user can read machine history but cannot change a machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(FleetRpcs);
      const user = yield* signIn("user");
      const { machineId, spec, now } = yield* addMachine;

      yield* MachineStore.use((machines) =>
        machines.recordUsage({
          machineId,
          usage: { ...sampleUsage(spec, now), cpuUsedShare: 0.5 },
        }),
      );

      const refused = yield* Effect.forEach(
        [
          client.RenameMachine({ machineId, customName: "Office" }, user),
          client.SetMachinePurpose({ machineId, purpose: "server" }, user),
          client.SetMachineFeature({ machineId, feature: "sessions", enabled: false }, user),
        ],
        Effect.flip,
      );

      assert.deepEqual(
        refused.map(({ _tag }) => _tag),
        ["Forbidden", "Forbidden", "Forbidden"],
      );

      const history = yield* client.ReadMachineReadings({ machineId, range: "hour" }, user);
      assert.deepEqual(
        history.readings.map(({ cpu }) => cpu),
        [0.5],
      );
    }).pipe(Effect.provide(dashboard)),
  ),
);

test(
  "an offline machine's repositories leave the fleet with the feature, and return with its folders",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(FleetRpcs);
      const feed = yield* FleetFeed;
      const admin = yield* signIn("admin");
      const { machineId, now } = yield* addMachine;

      yield* CheckoutStore.use((checkouts) =>
        checkouts.replace({
          machineId,
          checkouts: [
            {
              path: "/work/pump",
              identity: { _tag: "Remote", host: "example.test", path: "orchard/pump" },
              originUrl: null,
              directoryName: "pump",
              worktree: { _tag: "Main" },
              placement: { _tag: "Repositories" },
              status: { _tag: "Failed", message: "Not read" },
              github: null,
              scannedAt: now,
            },
          ],
        }),
      );
      yield* feed.invalidate;

      const shown = feed.current.pipe(
        Effect.map(({ machines, repositories }) => ({
          folders: machines.flatMap(({ discoveryRoots }) => discoveryRoots.map(({ path }) => path)),
          repositories: repositories.map(({ name }) => name),
        })),
      );

      const everything = { folders: ["~/Code"], repositories: ["pump"] };
      const repositories = { machineId, feature: "repositories" } as const;

      assert.deepEqual(yield* shown, everything);
      yield* client.SetMachineFeature({ ...repositories, enabled: false }, admin);
      assert.deepEqual(yield* shown, { folders: [], repositories: [] });
      yield* client.SetMachinePurpose({ machineId, purpose: "development" }, admin);
      assert.deepEqual(yield* shown, { folders: [], repositories: [] });
      yield* client.SetMachineFeature({ ...repositories, enabled: true }, admin);
      assert.deepEqual(yield* shown, everything);
    }).pipe(Effect.provide(dashboard)),
  ),
);
