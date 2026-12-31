import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Option, Queue, Stream, SubscriptionRef } from "effect";
import { RpcTest } from "effect/rpc";
import { assert, test } from "ubqtest";

import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import { FleetRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { everyActivity } from "@fleetfrog/protocol/domain/activity";
import { fleetsFrom } from "@fleetfrog/protocol/domain/fleetChange";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../activity/activityStore.ts";
import { AgentAuthenticationLive } from "../agents/agentAuthenticationLive.ts";
import { AgentHandlers } from "../agents/agentHandlers.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo, sampleUsage } from "../demo/demoWorld.ts";
import { HubServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { TailscaleReadings } from "../tailscale/tailscaleReadings.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { DashboardPresence } from "./dashboardPresence.ts";
import { FleetHandlers } from "./fleetHandlers.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const handlers = Layer.mergeAll(
  FleetHandlers,
  DashboardAuthenticationLive,
  AgentHandlers,
  AgentAuthenticationLive,
).pipe(Layer.provideMerge(HubServices));

const dashboard = handlers.pipe(Layer.provide(testHubConfig({ demo: true })));

const openDashboard = handlers.pipe(
  Layer.provide(testHubConfig({ demo: true, authModeOverride: "none" })),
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
  const { token, tokenHash } = issueAgentToken();
  const [spec] = demoMachines;
  assert(spec);

  yield* MachineStore.use((machines) =>
    machines.create({
      id: machineId,
      owner: null,
      purpose: null,
      features: { repositories: true, sessions: true },
      tokenHash,
      info: machineInfo(spec, now, "1.0.0"),
      discoveryRoots: ["~/Code"],
      pairedAt: now,
    }),
  );

  return { machineId, spec, now, agent: { headers: { authorization: `Bearer ${token}` } } };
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
          client.SetMachineLinks({ machineId, links: [] }, user),
          client.SetMachineFeature({ machineId, feature: "sessions", enabled: false }, user),
        ],
        Effect.flip,
      );

      assert.deepEqual(
        refused.map(({ _tag }) => _tag),
        ["Forbidden", "Forbidden", "Forbidden", "Forbidden"],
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
      const { machineId, now, agent } = yield* addMachine;
      const reports = yield* RpcTest.makeClient(AgentRpcs);

      yield* reports.Report(
        {
          report: {
            _tag: "Discovery",
            roots: [{ path: "~/Code", status: "Folder" }],
            completedAt: now,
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
          },
        },
        agent,
      );

      const shown = feed.current("admin").pipe(
        Effect.map(({ machines, repositories }) => ({
          folders: machines.flatMap(({ discoveryRoots }) => discoveryRoots.map(({ path }) => path)),
          repositories: repositories.map(({ name }) => name),
        })),
      );

      const searchedNothing = reports.Report(
        { report: { _tag: "Discovery", roots: [], completedAt: now, checkouts: [] } },
        agent,
      );

      const everything = { folders: ["~/Code"], repositories: ["pump"] };
      const repositories = { machineId, feature: "repositories" } as const;

      assert.deepEqual(yield* shown, everything);
      yield* client.SetMachineFeature({ ...repositories, enabled: false }, admin);
      assert.deepEqual(yield* shown, { folders: [], repositories: [] });
      yield* client.SetMachinePurpose({ machineId, purpose: "development" }, admin);
      assert.deepEqual(yield* shown, { folders: [], repositories: [] });
      yield* searchedNothing;
      yield* client.SetMachineFeature({ ...repositories, enabled: true }, admin);
      assert.deepEqual(yield* shown, everything);
      yield* searchedNothing;
      assert.deepEqual(yield* shown, everything);
    }).pipe(Effect.provide(dashboard)),
  ),
);

test(
  "concurrent folder additions survive a removal and a stale choice of default",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(FleetRpcs);
      const admin = yield* signIn("admin");
      const { machineId } = yield* addMachine;

      const add = (path: string) =>
        client.SetDiscoveryRoots({ machineId, action: "Add", path }, admin);

      const machines = yield* MachineStore;

      yield* overlapWrites(
        machines.setDiscoveryRoots({ machineId, roots: ["~/Code", "~/One"] }),
        add("~/Two"),
      );
      assert.deepEqual((yield* machines.find(machineId)).discoveryRoots, [
        "~/Code",
        "~/One",
        "~/Two",
      ]);
      yield* client.SetDiscoveryRoots({ machineId, action: "Remove", path: "~/Code" }, admin);
      yield* client.SetDiscoveryRoots({ machineId, action: "MakeDefault", path: "~/Two" }, admin);
      yield* client.SetDiscoveryRoots({ machineId, action: "MakeDefault", path: "~/Code" }, admin);
      yield* add("~/One");
      assert.deepEqual((yield* machines.find(machineId)).discoveryRoots, ["~/Two", "~/One"]);
    }).pipe(Effect.provide(dashboard)),
  ),
);

test(
  "a machine change that waits for another one starts from what that one saved",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(FleetRpcs);
      const machines = yield* MachineStore;
      const admin = yield* signIn("admin");
      const { machineId } = yield* addMachine;

      yield* overlapWrites(
        machines.rename({ machineId, customName: "Orchard" }),
        client.RenameMachine({ machineId, customName: "Greenhouse" }, admin),
      );

      const activity = yield* ActivityStore.use((store) =>
        store.activity({
          reader: { userId: null, role: "admin" },
          filter: everyActivity,
          limit: 10,
        }),
      );

      assert.deepEqual(
        activity.entries.flatMap((entry) =>
          entry._tag === "Event" && entry.event._tag === "MachineRenamed"
            ? [[entry.event.from, entry.event.to]]
            : [],
        ),
        [["Orchard", "Greenhouse"]],
      );

      const [, archiveFolder] = yield* overlapWrites(
        machines.setDiscoveryRoots({ machineId, roots: ["~/Orchard/Code"] }),
        client.SetArchiveFolder({ machineId, folder: "~/Orchard" }, admin).pipe(Effect.flip),
      );

      assert.equal(archiveFolder._tag, "InvalidArchiveFolder");

      yield* overlapWrites(
        machines.setFeature({ machineId, feature: "repositories", enabled: false }),
        client.SetMachineFeature({ machineId, feature: "repositories", enabled: true }, admin),
      );
      assert.equal((yield* machines.find(machineId)).features.repositories, true);
    }).pipe(Effect.provide(dashboard)),
  ),
);

test(
  "sends the trash and the archive to admins only, at first and as they change",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(FleetRpcs);
      const reports = yield* RpcTest.makeClient(AgentRpcs);
      const user = yield* signIn("user");
      const admin = yield* signIn("admin");
      const { spec, now, agent } = yield* addMachine;

      const reportAll = Effect.fnUntraced(function* (name: string, copies: number) {
        const checkout = (folder: string, placement: Checkout["placement"]): Checkout => ({
          path: `/work/${folder}/${name}`,
          identity: { _tag: "Remote", host: "example.test", path: `orchard/${folder}-${name}` },
          originUrl: null,
          directoryName: name,
          worktree: { _tag: "Main" },
          placement,
          status: { _tag: "Failed", message: "Not read" },
          github: null,
          scannedAt: now,
        });

        yield* reports.Report(
          {
            report: {
              _tag: "Trash",
              items: [
                {
                  id: TrashId.make(randomUUID()),
                  originalPath: `/work/${name}`,
                  identity: { _tag: "Remote", host: "example.test", path: `orchard/${name}` },
                  directoryName: name,
                  branch: null,
                  lastCommit: null,
                  trashedAt: now,
                  sizeBytes: 1,
                  worktrees: [],
                },
              ],
            },
          },
          agent,
        );
        yield* reports.ReportUsage({ usage: sampleUsage(spec, now) }, agent);
        yield* reports.Report(
          {
            report: {
              _tag: "Discovery",
              roots: [{ path: "~/Code", status: "Folder" }],
              completedAt: now,
              checkouts: [
                ...Array.from({ length: copies }, (_, index) => ({
                  ...checkout("listed", { _tag: "Repositories" }),
                  path: `/work/listed/${name}/${index}`,
                })),
                checkout("archived", { _tag: "Archive", originalPath: null, archivedAt: null }),
              ],
            },
          },
          agent,
        );
      });

      const watch = Effect.fnUntraced(function* (viewer: typeof user) {
        const fleets = yield* Queue.unbounded<Fleet>();

        yield* client.WatchFleet(undefined, viewer).pipe(
          fleetsFrom,
          Stream.runForEach((fleet) => Queue.offer(fleets, fleet)),
          Effect.forkScoped,
        );

        return (name: string) =>
          Queue.take(fleets).pipe(
            Effect.map(({ machines, repositories, archive }) => ({
              repositories: repositories.map((repository) => repository.name),
              archive: archive.map((repository) => repository.name),
              trash: machines.flatMap(({ trash }) => trash.map((item) => item.originalPath)),
              load: machines.map(({ usage }) => usage !== null),
              folders: machines.flatMap(({ discoveryRoots }) =>
                discoveryRoots.map(({ path }) => path),
              ),
            })),
            Effect.repeat({
              until: ({ repositories }) => repositories.includes(`listed-${name}`),
            }),
          );
      });

      yield* reportAll("first", 501);

      for (const viewer of [user, admin]) {
        const sizes = (headers: Readonly<Record<string, string>>) =>
          client.WatchFleet(undefined, { headers }).pipe(
            Stream.takeUntil((change) => !change.more),
            Stream.map(
              ({ changedMachines }) =>
                changedMachines.flatMap(({ changedCheckouts }) => changedCheckouts).length,
            ),
            Stream.runCollect,
          );

        const complete = viewer === admin ? [502] : [501];

        assert.deepEqual(yield* sizes(viewer.headers), complete);
        assert.deepEqual(yield* sizes({ ...viewer.headers, "x-fleetfrog-view": "full" }), complete);
        assert.deepEqual(
          yield* sizes({ ...viewer.headers, "x-fleetfrog-view": "batched" }),
          viewer === admin ? [500, 2] : [500, 1],
        );

        const overview = yield* client
          .WatchFleet(undefined, { headers: { ...viewer.headers, "x-fleetfrog-view": "overview" } })
          .pipe(fleetsFrom, Stream.runHead, Effect.flatMap(Effect.fromOption));

        assert.deepEqual(overview.repositories, []);
        assert.deepEqual(overview.archive, []);
        assert.deepEqual(
          overview.machines.map((machine) => machine.repositoryTotals),
          [{ total: 1, cloned: 1, problems: 1, uncommitted: 0, toPush: 0, toPull: 0 }],
        );
        assert.equal(overview.machines[0]?.trash.length, viewer === admin ? 1 : 0);
      }

      const userSees = yield* watch(user);
      const adminSees = yield* watch(admin);

      const shownTo = (name: string) => ({
        user: {
          repositories: [`listed-${name}`],
          archive: [],
          trash: [],
          load: [true],
          folders: ["~/Code"],
        },
        admin: {
          repositories: [`listed-${name}`],
          archive: [`archived-${name}`],
          trash: [`/work/${name}`],
          load: [true],
          folders: ["~/Code"],
        },
      });

      assert.deepEqual(
        { user: yield* userSees("first"), admin: yield* adminSees("first") },
        shownTo("first"),
      );
      assert.equal(
        yield* DashboardPresence.use(({ watchers }) => SubscriptionRef.get(watchers)),
        0,
      );
      yield* reportAll("second", 1);
      assert.deepEqual(
        { user: yield* userSees("second"), admin: yield* adminSees("second") },
        shownTo("second"),
      );
    }).pipe(Effect.provide(dashboard)),
  ),
);

test(
  "a visitor to a hub without sign-in doesn't see a machine's Tailscale device",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(FleetRpcs);
      const { machineId, spec, now } = yield* addMachine;

      const device = {
        nodeId: TailscaleNodeId.make("ngreenhouseCNTRL"),
        name: "greenhouse.tail1234.ts.net",
        addresses: ["100.64.0.1"],
        os: "linux",
        version: "1.98.2",
        updateAvailable: false,
        connection: { _tag: "Online" },
        keyExpiresAt: null,
        canBeAdded: true,
      } as const;

      yield* MachineStore.use((machines) =>
        machines.recordUsage({
          machineId,
          usage: sampleUsage(spec, now),
          tailscaleNode: device.nodeId,
        }),
      );
      yield* TailscaleReadings.use((readings) =>
        SubscriptionRef.set(readings, {
          reading: {
            clientSecret: "tskey-client-kSeed1CNTRL-seedseedseed",
            devices: new Map([[device.nodeId, device]]),
            readAt: now,
          },
          failure: null,
        }),
      );

      const known = yield* FleetFeed.use((feed) => feed.current("admin"));
      assert.equal(known.machines[0]?.tailscale?.name, device.name);

      const shown = yield* client
        .WatchFleet()
        .pipe(fleetsFrom, Stream.runHead, Effect.map(Option.getOrThrow));

      assert.deepEqual(
        shown.machines.map(({ id, tailscale }) => [id, tailscale]),
        [[machineId, null]],
      );
    }).pipe(Effect.provide(openDashboard)),
  ),
);

test(
  "only agents reporting idle on external power get a daily measurement command",
  liveEffect(() =>
    Effect.gen(function* () {
      const reports = yield* RpcTest.makeClient(AgentRpcs);
      const { machineId, spec, now, agent } = yield* addMachine;
      const sessions = yield* AgentSessions;

      const stream = yield* sessions.connect({
        machineId,
        capabilities: {
          allowedTiers: [],
          policyReadable: true,
          updatesItself: false,
          measuresDiskUse: true,
        },
      });

      const commands = yield* stream.pipe(
        Stream.filter((command) => command._tag !== "Configure"),
        Stream.toQueue({ capacity: "unbounded" }),
      );

      const usage = sampleUsage(spec, now);
      yield* reports.ReportUsage({ usage }, agent);
      yield* reports.ReportUsage({ usage, readyToMeasureDisk: false }, agent);
      yield* sessions.refresh([machineId]);
      assert.equal((yield* Queue.take(commands))._tag, "Refresh");
      yield* reports.ReportUsage({ usage, readyToMeasureDisk: true }, agent);
      assert.equal((yield* Queue.take(commands))._tag, "MeasureDiskUse");
      yield* reports.ReportUsage({ usage, readyToMeasureDisk: false }, agent);
      assert.equal((yield* Queue.take(commands))._tag, "StopMeasuringDiskUse");
    }).pipe(Effect.scoped, Effect.provide(dashboard)),
  ),
);

test(
  "a feature the machine's agent doesn't have can be turned off but not on",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(FleetRpcs);
      const admin = yield* signIn("admin");
      const { machineId } = yield* addMachine;
      const machines = yield* MachineStore;
      const { info } = yield* machines.find(machineId);
      yield* machines.recordConnection({ machineId, info: { ...info, supports: ["sessions"] } });

      const turnOn = (feature: "repositories" | "sessions") =>
        client.SetMachineFeature({ machineId, feature, enabled: true }, admin);

      assert.match(yield* Effect.flip(turnOn("repositories")), {
        _tag: "FeatureUnsupported",
        feature: "repositories",
      });
      yield* turnOn("sessions");
      assert.deepEqual((yield* machines.find(machineId)).features, {
        repositories: false,
        sessions: true,
      });

      yield* client.SetMachineFeature(
        { machineId, feature: "repositories", enabled: false },
        admin,
      );
      yield* machines.recordConnection({ machineId, info });
      assert.deepEqual((yield* machines.find(machineId)).features, {
        repositories: false,
        sessions: true,
      });
    }).pipe(Effect.provide(dashboard)),
  ),
);
