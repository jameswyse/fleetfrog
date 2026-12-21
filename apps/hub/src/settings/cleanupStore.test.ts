import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, describe, test } from "ubqtest";

import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { CleanupStore } from "./cleanupStore.ts";
import { PollingStore } from "./pollingStore.ts";

import type { PollingSettings } from "@fleetfrog/protocol/domain/polling";

const polling: PollingSettings = {
  idleStatusSeconds: 60,
  watchingStatusSeconds: 10,
  discoverySeconds: 600,
  githubSeconds: 300,
};

const withPolling = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into settings ${sql.insert({ id: 1, polling_json: JSON.stringify(polling) })}`;
  }),
).pipe(Layer.provideMerge(TestDatabase));

const Stores = Layer.merge(CleanupStore.layer, PollingStore.layer);

describe("cleanupStore", () => {
  test(
    "reads the default ignored branches when only polling settings are stored",
    testEffect(() =>
      Effect.gen(function* () {
        const cleanup = yield* CleanupStore;
        const stored = yield* PollingStore;

        assert.deepEqual(yield* SubscriptionRef.get(cleanup.settings), defaultCleanupSettings);
        assert.deepEqual(yield* SubscriptionRef.get(stored.settings), polling);
      }).pipe(Effect.provide(Stores.pipe(Layer.provideMerge(withPolling)))),
    ),
  );

  test(
    "keeps an edited list and the polling settings when the hub restarts",
    testEffect(() =>
      Effect.gen(function* () {
        const edited = { ignoredBranches: [...defaultCleanupSettings.ignoredBranches, "release"] };

        yield* Effect.gen(function* () {
          const cleanup = yield* CleanupStore;

          yield* cleanup.update({ branch: "release", ignored: true });
        }).pipe(Effect.provide(CleanupStore.layer, { local: true }));

        const reloaded = yield* Effect.gen(function* () {
          const cleanup = yield* CleanupStore;
          const stored = yield* PollingStore;

          return {
            cleanup: yield* SubscriptionRef.get(cleanup.settings),
            polling: yield* SubscriptionRef.get(stored.settings),
          };
        }).pipe(Effect.provide(Stores, { local: true }));

        assert.deepEqual(reloaded, { cleanup: edited, polling });
      }).pipe(Effect.provide(withPolling)),
    ),
  );
});
