import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { assert, test } from "ubqtest";

import { GithubCli, MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../machines/machineStore.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { CheckoutStore } from "./checkoutStore.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";

const at = DateTime.makeUnsafe("2026-09-01T00:00:00.000Z");

const checkout = (directoryName: string, message = "Not read"): Checkout => ({
  path: `/work/${directoryName}`,
  identity: RepositoryIdentity.cases.Remote.make({
    host: "example.test",
    path: `orchard/${directoryName}`,
  }),
  originUrl: null,
  directoryName,
  worktree: { _tag: "Main" },
  placement: { _tag: "Repositories" },
  status: { _tag: "Failed", message },
  github: null,
  scannedAt: at,
});

const pairMachine = Effect.fnUntraced(function* () {
  const id = MachineId.make(randomUUID());

  yield* MachineStore.use(({ create }) =>
    create({
      owner: null,
      purpose: null,
      features: { repositories: true, sessions: true },
      id,
      tokenHash: id,
      info: {
        hostname: "studio",
        prettyName: null,
        platform: "darwin",
        homeDirectory: "/work",
        agentVersion: "1.0.0",
        agentRuntime: "rust",
        githubCli: GithubCli.cases.Unavailable.make({ reason: "" }),
        system: null,
      },
      discoveryRoots: [],
      pairedAt: at,
    }),
  );

  return id;
});

test(
  "a report changes its own machine's working copies and leaves every other machine's as they were",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* CheckoutStore;
      const reporting = yield* pairMachine();
      const quiet = yield* pairMachine();

      const paths = Effect.map(store.onMachine(reporting), (copies) => new Set(copies.keys()));

      assert.deepEqual(yield* paths, new Set());
      yield* store.replace({
        machineId: reporting,
        checkouts: [checkout("pump"), checkout("gate")],
      });
      yield* store.replace({ machineId: quiet, checkouts: [checkout("pump")] });
      assert.deepEqual(yield* paths, new Set(["/work/gate", "/work/pump"]));

      const untouched = yield* store.onMachine(quiet);

      yield* store.apply({
        machineId: reporting,
        changed: [checkout("pump", "Unreadable"), checkout("roof")],
        removedPaths: ["/work/gate"],
      });

      assert.deepEqual(
        yield* store.onMachine(reporting),
        new Map([
          ["/work/pump", checkout("pump", "Unreadable")],
          ["/work/roof", checkout("roof")],
        ]),
      );
      assert.equal(yield* store.onMachine(quiet), untouched);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(CheckoutStore.layer, MachineStore.layer).pipe(Layer.provide(TestDatabase)),
      ),
    ),
  ),
);

test(
  "a scan that found nothing new keeps the working copies already read",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* CheckoutStore;
      const machineId = yield* pairMachine();
      yield* store.replace({ machineId, checkouts: [checkout("pump")] });
      const before = yield* store.onMachine(machineId);
      yield* store.apply({ machineId, changed: [], removedPaths: [] });
      assert.equal(yield* store.onMachine(machineId), before);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(CheckoutStore.layer, MachineStore.layer).pipe(Layer.provide(TestDatabase)),
      ),
    ),
  ),
);
