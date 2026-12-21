import { Clock, Duration, Effect, Layer, Option, Stream } from "effect";
import { assert, describe, test } from "ubqtest";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ActionDispatcher } from "../actions/actionDispatcher.ts";
import { ActivityFeed } from "../activity/activityFeed.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { StoredServices } from "../hubServices.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { DemoFleet } from "./demoFleet.ts";
import { demoMachines } from "./demoFleetData.ts";

import type { Fleet, MachineCheckout } from "@fleetfrog/protocol/domain/fleet";

const config = testHubConfig({ dashboardPort: 0, agentPort: 0, agentTls: "none", demo: true });

const fastDemo = Layer.effect(Clock.Clock)(
  Clock.Clock.useSync((clock): Clock.Clock => ({
    currentTimeMillis: clock.currentTimeMillis,
    currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    sleep: (duration) => clock.sleep(Duration.divideUnsafe(duration, 10)),
  })),
);

const DemoHub = DemoFleet.pipe(
  Layer.provide(fastDemo),
  Layer.provideMerge(StoredServices),
  Layer.provide(configuredStore),
  Layer.provide(TestDatabase),
  Layer.provide(config),
);

const fleetWhere = (ready: (fleet: Fleet) => boolean) =>
  FleetFeed.use(({ watch }) =>
    watch.pipe(Stream.filter(ready), Stream.runHead, Effect.map(Option.getOrThrow)),
  ).pipe(Effect.timeout("10 seconds"));

const fullyReported = (fleet: Fleet) =>
  fleet.machines.length === demoMachines.length &&
  fleet.machines.every(
    (machine) => machine.connection._tag === "Online" && machine.lastDiscoveryAt !== null,
  ) &&
  fleet.repositories.length > 0;

function upstreamOf({ checkout }: MachineCheckout) {
  const { status } = checkout;

  return status._tag === "Read" && status.git.head._tag === "Branch"
    ? {
        upstream: status.git.head.upstream,
        changed: status.git.changed.total,
        operation: status.git.operation,
      }
    : null;
}

function find(fleet: Fleet, matches: (entry: MachineCheckout) => boolean) {
  const found = fleet.repositories.flatMap(({ checkouts }) => checkouts).find(matches);

  if (found === undefined) {
    throw new Error("The demo fleet has no checkout in that state.");
  }

  return found;
}

function current(fleet: Fleet, target: MachineCheckout) {
  return fleet.repositories
    .flatMap(({ checkouts }) => checkouts)
    .find(
      ({ machineId, checkout }) =>
        machineId === target.machineId &&
        checkout.path === target.checkout.path &&
        repositoryKey(checkout.identity) === repositoryKey(target.checkout.identity),
    );
}

const pull = Effect.fn("pull")(function* (target: MachineCheckout) {
  const dispatcher = yield* ActionDispatcher;
  const activity = yield* ActivityFeed;

  const batchId = yield* dispatcher.start(
    {
      _tag: "Pull",
      targets: [
        {
          machineId: target.machineId,
          path: target.checkout.path,
          repositoryKey: repositoryKey(target.checkout.identity),
        },
      ],
      scope: { _tag: "Checkout", machineId: target.machineId, path: target.checkout.path },
    },
    null,
  );

  return yield* activity.watchBatch(batchId).pipe(
    Stream.map(({ runs }) => runs[0]?.run.state),
    Stream.filter((state) => state?._tag === "Finished"),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeout("10 seconds"),
  );
});

describe("DemoFleet", () => {
  test(
    "reports every demo machine and its repositories through the agent protocol",
    liveEffect(() =>
      Effect.gen(function* () {
        const fleet = yield* fleetWhere(fullyReported);

        assert.deepEqual(
          fleet.machines.map(machineLabel),
          demoMachines.map((machine) => machine.prettyName ?? machine.hostname),
        );
        assert.greaterThan(fleet.archive.length, 0);
      }).pipe(Effect.provide(DemoHub)),
    ),
  );

  test(
    "fast-forwards a checkout that is behind and refuses one with changes",
    liveEffect(() =>
      Effect.gen(function* () {
        const fleet = yield* fleetWhere(fullyReported);

        const behind = find(fleet, (entry) => {
          const state = upstreamOf(entry);

          return (
            state !== null &&
            state.changed === 0 &&
            (state.upstream?.behind ?? 0) > 0 &&
            (state.upstream?.ahead ?? 0) === 0
          );
        });

        const commits = upstreamOf(behind)?.upstream?.behind;

        assert(commits !== undefined);

        assert.match(yield* pull(behind), {
          outcome: { _tag: "Succeeded", result: { _tag: "FastForwarded", commits } },
        });

        const after = yield* fleetWhere((next) => {
          const entry = current(next, behind);

          return entry !== undefined && upstreamOf(entry)?.upstream?.behind === 0;
        });

        assert(current(after, behind) !== undefined);

        const changed = find(after, (entry) => {
          const state = upstreamOf(entry);

          return state !== null && state.operation === null && state.changed > 0;
        });

        const files = upstreamOf(changed)?.changed;

        assert(files !== undefined);
        assert.match(yield* pull(changed), {
          outcome: { _tag: "Skipped", reason: { _tag: "UncommittedChanges", files } },
        });
      }).pipe(Effect.provide(DemoHub)),
    ),
  );
});
