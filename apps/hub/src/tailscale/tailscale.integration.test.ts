import { isDeepStrictEqual } from "node:util";

import { Effect, Option, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { fleetsFrom } from "@fleetfrog/protocol/domain/fleetChange";
import { deviceLabel, TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { sampleUsage } from "../demo/demoWorld.ts";
import { issueAgentToken } from "../pairing/agentTokens.ts";
import { clientSecret, testDevice, testTailscale } from "./testTailscale.ts";

const [machine] = demoMachines;
assert(machine);

const nodeIdOf = (name: string) => TailscaleNodeId.make(testDevice(name).nodeId);

const becomes = <A, E, R>(values: Stream.Stream<A, E, R>, expected: NoInfer<A>) =>
  values.pipe(
    Stream.filter((value) => isDeepStrictEqual(value, expected)),
    Stream.runHead,
    Effect.timeout("10 seconds"),
  );

const latest = <A, E, R>(values: Stream.Stream<A, E, R>) =>
  values.pipe(Stream.runHead, Effect.map(Option.getOrThrow));

const setUp = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const { agent, asMachine, dashboard, now, signIn } = hub;

  yield* Effect.forkScoped(hub.keepReadingTailscale);

  const admin = { headers: { cookie: yield* signIn("owner") } };
  const user = { headers: { cookie: yield* signIn("visitor", "user") } };

  yield* Effect.forkScoped(Stream.runDrain(dashboard.StayPresent(undefined, user)));

  const fleetFor = (viewer: typeof admin) =>
    dashboard.WatchFleet(undefined, viewer).pipe(
      fleetsFrom,
      Stream.map(({ machines }) => machines[0]?.tailscale?.name ?? null),
    );

  const status = dashboard.WatchTailscale(undefined, admin);

  const lists = status.pipe(
    Stream.map((read) => ({
      unpaired: read?.unpaired.map(deviceLabel) ?? null,
      ignored: read?.ignored.map(deviceLabel) ?? null,
    })),
  );

  const reportUsage = (tailscaleNode?: string) =>
    agent.ReportUsage(
      { usage: sampleUsage(machine, now), ...(tailscaleNode !== undefined && { tailscaleNode }) },
      asMachine,
    );

  return { ...hub, admin, user, fleetFor, status, lists, reportUsage };
});

test(
  "a machine is known by the device its agent reports, never by its name, and only to admins",
  liveEffect(() => {
    const { fetch } = testTailscale([
      testDevice(machine.hostname),
      testDevice("greenhouse", { os: "macOS" }),
      testDevice("phone", { os: "iOS" }),
      testDevice("neighbour", { isExternal: true }),
      testDevice("runner", { isEphemeral: true }),
    ]);

    return Effect.gen(function* () {
      const { admin, user, dashboard, feed, fleetFor, lists, machineId, machines, now, ...hub } =
        yield* setUp;

      const greenhouse = "greenhouse.tail1234.ts.net";
      const notFound = null;

      yield* dashboard.ConnectTailscale({ clientSecret }, admin);
      yield* becomes(lists, { unpaired: ["greenhouse", machine.hostname], ignored: [] });
      assert.deepEqual(yield* latest(fleetFor(admin)), notFound);

      yield* hub.reportUsage(nodeIdOf("greenhouse"));
      yield* becomes(fleetFor(admin), greenhouse);
      yield* becomes(lists, { unpaired: [machine.hostname], ignored: [] });

      yield* hub.reportUsage();
      assert.deepEqual(yield* latest(fleetFor(admin)), greenhouse);
      assert.deepEqual(yield* latest(fleetFor(user)), notFound);

      const { tokenHash } = issueAgentToken();
      const { info } = yield* machines.find(machineId);
      yield* machines.pairAgain({ machineId, tokenHash, info, pairedAt: now });
      yield* feed.invalidate;
      yield* becomes(fleetFor(admin), notFound);
      yield* becomes(lists, { unpaired: ["greenhouse", machine.hostname], ignored: [] });
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "ignored devices stay apart until they are restored, and the secret never leaves the hub",
  liveEffect(() => {
    const { fetch } = testTailscale([testDevice("greenhouse"), testDevice("shed")]);

    return Effect.gen(function* () {
      const { admin, dashboard, lists, sql, status } = yield* setUp;
      const nodeId = nodeIdOf("shed");

      yield* dashboard.ConnectTailscale({ clientSecret }, admin);
      yield* becomes(lists, { unpaired: ["greenhouse", "shed"], ignored: [] });

      yield* dashboard.ChangeIgnoredTailscaleDevices({ nodeId, ignored: true }, admin);
      yield* becomes(lists, { unpaired: ["greenhouse"], ignored: ["shed"] });

      yield* dashboard.ConnectTailscale({ clientSecret }, admin);
      yield* becomes(lists, { unpaired: ["greenhouse"], ignored: ["shed"] });
      assert(!JSON.stringify(yield* latest(status)).includes("tskey"));

      yield* dashboard.ChangeIgnoredTailscaleDevices({ nodeId, ignored: false }, admin);
      yield* becomes(lists, { unpaired: ["greenhouse", "shed"], ignored: [] });

      yield* dashboard.DisconnectTailscale(undefined, admin);
      assert.equal(yield* latest(status), null);

      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual(
        entries.map(({ event }) => event),
        [
          { _tag: "TailscaleConnected" },
          { _tag: "TailscaleConnected", replaced: true },
          { _tag: "TailscaleDisconnected" },
        ],
      );
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "a client secret Tailscale refuses isn't saved, and only an admin can see or change the connection",
  liveEffect(() => {
    const { fetch } = testTailscale([testDevice("greenhouse")]);

    return Effect.gen(function* () {
      const { admin, user, dashboard, status } = yield* setUp;
      const wrong = "tskey-client-kSeed1CNTRL-weedweedweed";

      const refused = yield* dashboard
        .ConnectTailscale({ clientSecret: wrong }, admin)
        .pipe(Effect.flip);

      assert.equal(refused._tag, "TailscaleRejected");
      assert(!String(refused).includes("weedweedweed"));
      assert.equal(yield* latest(status), null);

      for (const attempt of [
        dashboard.ConnectTailscale({ clientSecret }, user),
        dashboard.DisconnectTailscale(undefined, user),
        dashboard.ChangeIgnoredTailscaleDevices(
          { nodeId: nodeIdOf("greenhouse"), ignored: true },
          user,
        ),
        Stream.runHead(dashboard.WatchTailscale(undefined, user)),
      ]) {
        assert.equal((yield* Effect.flip(attempt))._tag, "Forbidden");
      }
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "a secret Tailscale starts to refuse keeps the devices it read, and only admins see the alert",
  liveEffect(() => {
    const { fetch, refuseWith } = testTailscale([testDevice("greenhouse")]);

    return Effect.gen(function* () {
      const { admin, user, checkAlerts, dashboard, fleetFor, lists, reportUsage } = yield* setUp;
      yield* reportUsage(nodeIdOf("greenhouse"));
      yield* dashboard.ConnectTailscale({ clientSecret }, admin);
      yield* becomes(fleetFor(admin), "greenhouse.tail1234.ts.net");

      refuseWith(401, "/tailnet/-/devices");
      yield* dashboard.ChangeIgnoredTailscaleDevices(
        { nodeId: nodeIdOf("shed"), ignored: true },
        admin,
      );

      yield* becomes(lists, { unpaired: [], ignored: [] });

      const alerts = yield* checkAlerts().pipe(
        Effect.repeat({ until: ({ length }) => length > 0 }),
        Effect.timeout("10 seconds"),
      );

      assert.match(alerts, [
        {
          condition: "integration-not-working",
          title: "Tailscale refused the client secret",
          fixPath: "/settings/tailscale",
        },
      ]);
      assert.deepEqual(yield* latest(dashboard.WatchAlerts(undefined, admin)), alerts);
      assert.deepEqual(yield* latest(dashboard.WatchAlerts(undefined, user)), []);
      assert.equal(yield* latest(fleetFor(admin)), "greenhouse.tail1234.ts.net");
      assert.equal(yield* latest(fleetFor(user)), null);
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);
