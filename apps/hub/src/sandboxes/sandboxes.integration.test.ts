import { Effect, Option, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { MachineGroup, MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { sandboxProviderNames } from "@fleetfrog/protocol/domain/sandbox";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { testBoat } from "./boat/testBoat.ts";
import { testExeDev } from "./exeDev/testExeDev.ts";
import { testFly } from "./fly/testFly.ts";
import { fetchFrom } from "./testSandboxReadings.ts";

const key = "boat_seed";
const connection = { provider: "boat", key } as const;

const boat = () =>
  testBoat(key, [{ name: "greenhouse", awakeSince: "2026-12-05T08:00:00Z", dollars: 1.5 }]);

const setUp = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  yield* Effect.forkScoped(hub.keepReadingSandboxes);
  const admin = { headers: { cookie: yield* hub.signIn("owner") } };
  const user = { headers: { cookie: yield* hub.signIn("visitor", "user") } };

  return { ...hub, admin, user };
});

test(
  "an admin sees the Boat creator, but the audit log omits it and the key stays private",
  liveEffect(() => {
    const { fetch } = boat();

    return Effect.gen(function* () {
      const { admin, dashboard, sql } = yield* setUp;
      yield* dashboard.ConnectSandboxes(connection, admin);
      yield* Effect.forkScoped(Stream.runDrain(dashboard.StayPresent(undefined, admin)));

      const status = yield* dashboard.WatchSandboxes(undefined, admin).pipe(
        Stream.filter((current) => current.connected.some(({ reading }) => reading !== null)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(
        status.connected[0]?.reading?.awake.map(({ name }) => name),
        ["greenhouse"],
      );

      yield* dashboard.ConnectSandboxes(connection, admin);
      yield* dashboard.DisconnectSandboxes({ provider: "boat" }, admin);
      const entries = yield* recordedEntries(sql, ["Settings"]);

      assert.deepEqual(
        entries.map(({ event }) => event),
        [
          { _tag: "BoatConnected" },
          { _tag: "BoatConnected", replaced: true },
          { _tag: "BoatDisconnected" },
        ],
      );

      const shown = JSON.stringify([status, entries]);
      assert(!shown.includes(key));
      assert(!shown.includes("desktop-secret"));
      assert.equal(status.connected[0]?.reading?.awake[0]?.createdBy, "morgan@example.com");
      assert.notContains(JSON.stringify(entries), "morgan@example.com");
      assert(!shown.includes("secret-process"));
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "a key that can't read both the sandboxes and their cost isn't saved",
  liveEffect(() => {
    const { fetch, refuseWith } = boat();

    return Effect.gen(function* () {
      const { admin, dashboard } = yield* setUp;

      const wrong = yield* Effect.flip(
        dashboard.ConnectSandboxes({ ...connection, key: "boat_weed" }, admin),
      );

      assert.equal(wrong._tag, "SandboxKeyRejected");
      assert(!String(wrong).includes("boat_weed"));

      refuseWith(403, "api_key_expired");
      const expired = yield* Effect.flip(dashboard.ConnectSandboxes(connection, admin));
      assert.match(expired.message, /expired/);

      refuseWith(403, "api_key_action_forbidden", "/api/v1/sandboxes/costs");
      const narrow = yield* Effect.flip(dashboard.ConnectSandboxes(connection, admin));
      assert.match(narrow.message, /sandbox\.read/);

      const status = yield* dashboard
        .WatchSandboxes(undefined, admin)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.deepEqual(status.connected, []);
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "someone who isn't an admin can't see, connect, disconnect or place sandboxes",
  liveEffect(() => {
    const { fetch } = boat();

    return Effect.gen(function* () {
      const { admin, user, dashboard } = yield* setUp;
      yield* dashboard.ConnectSandboxes(connection, admin);

      for (const attempt of [
        dashboard.ConnectSandboxes(connection, user),
        dashboard.DisconnectSandboxes({ provider: "boat" }, user),
        dashboard.PlaceSandboxes({ before: null }, user),
        Stream.runHead(dashboard.WatchSandboxes(undefined, user)),
      ]) {
        assert.equal((yield* Effect.flip(attempt))._tag, "Forbidden");
      }
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "the sandboxes keep their place among the groups when Boat is disconnected and connected again",
  liveEffect(() => {
    const { fetch } = boat();

    return Effect.gen(function* () {
      const { admin, dashboard } = yield* setUp;

      const orchard = MachineGroup.make({
        id: MachineGroupId.make(crypto.randomUUID()),
        name: "Orchard",
        color: null,
        icon: null,
      });

      yield* dashboard.SaveMachineGroup({ group: orchard, machines: [] }, admin);
      yield* dashboard.ConnectSandboxes(connection, admin);
      yield* dashboard.PlaceSandboxes({ before: orchard.id }, admin);
      yield* dashboard.DisconnectSandboxes({ provider: "boat" }, admin);
      yield* dashboard.ConnectSandboxes(connection, admin);

      const status = yield* dashboard
        .WatchSandboxes(undefined, admin)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.equal(status.before, orchard.id);
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

const besideBoat = [
  {
    provider: "exeDev",
    service: testExeDev("exe1.seed", [
      { name: "trellis", samples: [{ timestamp: "2026-12-05T09:30:00Z" }] },
    ]),
    wrongKey: "exe1.weed",
    recorded: ["ExeDevConnected", "ExeDevDisconnected"],
    secrets: ["exe1.", "share-secret", "gardener@example.com"],
  },
  {
    provider: "fly",
    service: testFly("fm2_seed", [{ name: "trellis" }]),
    wrongKey: "fm2_weed",
    recorded: ["FlyConnected", "FlyDisconnected"],
    secrets: ["fm2_", "orchard-secret", "sprites.app"],
  },
] as const;

for (const { provider, service, wrongKey, recorded, secrets } of besideBoat) {
  test(
    `${sandboxProviderNames[provider]} connects beside Boat and disconnects alone, and nobody gets its token or private details`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { admin, user, dashboard, sql } = yield* setUp;
        yield* dashboard.ConnectSandboxes(connection, admin);
        yield* dashboard.ConnectSandboxes({ provider, key: service.key }, admin);
        yield* Effect.forkScoped(Stream.runDrain(dashboard.StayPresent(undefined, admin)));

        const status = yield* dashboard.WatchSandboxes(undefined, admin).pipe(
          Stream.filter(
            ({ connected }) =>
              connected.length === 2 && connected.every(({ reading }) => reading !== null),
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

        assert.deepEqual(
          status.connected.map((from) => [
            from.provider,
            from.reading?.awake.map(({ name }) => name),
          ]),
          [
            ["boat", ["greenhouse"]],
            [provider, ["trellis"]],
          ],
        );

        const refused = yield* Effect.flip(
          dashboard.ConnectSandboxes({ provider, key: wrongKey }, admin),
        );

        assert.equal(refused._tag, "SandboxKeyRejected");

        const forbidden = yield* Effect.flip(dashboard.DisconnectSandboxes({ provider }, user));

        assert.equal(forbidden._tag, "Forbidden");

        yield* dashboard.DisconnectSandboxes({ provider }, admin);

        const left = yield* dashboard
          .WatchSandboxes(undefined, admin)
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

        assert.deepEqual(
          left.connected.map((from) => from.provider),
          ["boat"],
        );

        const entries = yield* recordedEntries(sql, ["Settings"]);
        assert.deepEqual(
          entries.map(({ event }) => event._tag),
          ["BoatConnected", ...recorded],
        );

        const shown = JSON.stringify([status, String(refused), entries]);

        for (const secret of secrets) {
          assert.notContains(shown, secret);
        }
      }).pipe(
        Effect.provideService(
          FetchHttpClient.Fetch,
          fetchFrom({ boat: { key, fetch: boat().fetch }, [provider]: service }),
        ),
      ),
    ),
  );
}

test(
  "only admins can see or change runner prices and each actual change is recorded once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { admin, user, dashboard, sql } = yield* setUp;
      const linux = { _tag: "BuiltIn", name: "Linux x64" } as const;
      const large = { _tag: "Label", name: "orchard-large" } as const;
      const builtin = { runner: linux, price: 0.012 };
      const custom = { runner: large, price: 0.045 };
      const restore = { runner: linux, price: null };
      const remove = { runner: large, price: null };

      const prices = dashboard
        .WatchRunnerPrices(undefined, admin)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.equal(
        (yield* Effect.flip(Stream.runHead(dashboard.WatchRunnerPrices(undefined, user))))._tag,
        "Forbidden",
      );
      assert.equal(
        (yield* Effect.flip(dashboard.UpdateRunnerPrice({ change: builtin }, user)))._tag,
        "Forbidden",
      );
      assert.deepEqual(yield* prices, []);

      for (const change of [builtin, builtin, custom]) {
        yield* dashboard.UpdateRunnerPrice({ change }, admin);
      }

      assert.deepEqual(yield* prices, [builtin, custom]);
      yield* dashboard.UpdateRunnerPrice({ change: restore }, admin);
      assert.deepEqual(yield* prices, [custom]);
      yield* dashboard.UpdateRunnerPrice({ change: remove }, admin);
      assert.deepEqual(yield* prices, []);
      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual(
        entries.map(({ event }) => event),
        [builtin, custom, restore, remove].map((change) => ({
          _tag: "RunnerPriceChanged" as const,
          ...change,
        })),
      );
    }),
  ),
);
