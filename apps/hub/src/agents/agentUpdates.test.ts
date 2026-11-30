import { DateTime, Deferred, Effect, Fiber, Layer, Stream, SubscriptionRef } from "effect";
import { assert, describe, test } from "ubqtest";

import { AgentNotUpdatable } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../machines/machineStore.ts";
import { AgentSessions } from "./agentSessions.ts";
import { AgentUpdates } from "./agentUpdates.ts";
import { TestAgentSessions } from "./testAgentSessions.ts";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";

const studio = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");

const TestUpdates = AgentUpdates.layer.pipe(Layer.provideMerge(TestAgentSessions));

const capabilities = (updatesItself: boolean) =>
  ({
    actions: [],
    allowedTiers: ["update"],
    policyReadable: true,
    createsFolders: true,
    updatesItself,
    updatesT3Code: false,
    updatesT3CodeApp: false,
  }) satisfies AgentCapabilities;

const connectStudio = Effect.fnUntraced(function* (options: {
  readonly agentVersion: string;
  readonly updatesItself: boolean;
}) {
  const machines = yield* MachineStore;
  const sessions = yield* AgentSessions;

  yield* machines.create({
    id: studio,
    tokenHash: "hash",
    info: {
      hostname: "studio",
      prettyName: null,
      platform: "darwin",
      homeDirectory: "/Users/dev",
      agentVersion: options.agentVersion,
      agentRuntime: "rust",
      githubCli: { _tag: "Unavailable", reason: "" },
      system: null,
    },
    discoveryRoots: [],
    pairedAt: DateTime.makeUnsafe("2026-09-26T00:00:00.000Z"),
  });

  return yield* sessions.connect({
    machineId: studio,
    capabilities: capabilities(options.updatesItself),
  });
});

describe("AgentUpdates", () => {
  test(
    "sends the hub's version once and fails an agent that returns on its old one",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;
        const commands = yield* connectStudio({ agentVersion: "0.0.1", updatesItself: true });

        yield* updates.start(studio);

        const second = yield* Effect.flip(updates.start(studio));
        const sent = yield* commands.pipe(Stream.take(2), Stream.runCollect);

        assert.deepEqual(
          sent.map((command) => command._tag),
          ["Configure", "Update"],
        );
        assert.match(sent[1], { version: updates.targetVersion });
        assert.deepEqual(second, new AgentNotUpdatable({ machineId: studio }));
        assert.equal((yield* SubscriptionRef.get(updates.updates)).get(studio)?._tag, "Updating");

        yield* updates.connected({ machineId: studio, agentVersion: "0.0.1" });

        assert.deepEqual((yield* SubscriptionRef.get(updates.updates)).get(studio), {
          _tag: "Failed",
          version: updates.targetVersion,
          message: "The agent reconnected on 0.0.1 before the update finished.",
        });

        yield* updates.connected({ machineId: studio, agentVersion: updates.targetVersion });

        assert.equal((yield* SubscriptionRef.get(updates.updates)).has(studio), false);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "publishes only the transitions that change an update",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;

        yield* connectStudio({ agentVersion: "0.0.1", updatesItself: true }).pipe(Effect.asVoid);

        const subscribed = yield* Deferred.make<void>();

        const published = yield* SubscriptionRef.changes(updates.updates).pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.map((current) => current.get(studio)?._tag ?? "None"),
          Stream.take(4),
          Stream.runCollect,
          Effect.forkScoped,
        );

        yield* Deferred.await(subscribed);
        yield* updates.start(studio);
        yield* Effect.flip(updates.start(studio));
        yield* updates.connected({ machineId: studio, agentVersion: "0.0.1" });
        yield* updates.fail({
          machineId: studio,
          version: updates.targetVersion,
          message: "The agent reconnected on 0.0.1 before the update finished.",
        });
        yield* updates.connected({ machineId: studio, agentVersion: updates.targetVersion });

        assert.deepEqual(yield* Fiber.join(published), ["None", "Updating", "Failed", "None"]);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );

  test(
    "refuses an agent built from source",
    testEffect(() =>
      Effect.gen(function* () {
        const updates = yield* AgentUpdates;

        yield* connectStudio({ agentVersion: "0.0.1", updatesItself: false }).pipe(Effect.asVoid);

        const refused = yield* Effect.flip(updates.start(studio));

        assert.deepEqual(refused, new AgentNotUpdatable({ machineId: studio }));
        assert.equal((yield* SubscriptionRef.get(updates.updates)).size, 0);
      }).pipe(Effect.scoped, Effect.provide(TestUpdates)),
    ),
  );
});
