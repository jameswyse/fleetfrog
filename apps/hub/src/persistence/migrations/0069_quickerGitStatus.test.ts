import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { PollingStore } from "../../settings/pollingStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const saved = {
  idleStatusSeconds: 600,
  watchingStatusSeconds: 30,
  discoverySeconds: 900,
  githubSeconds: 1200,
};

const upgraded = (polling: typeof saved) =>
  PollingStore.use(({ settings }) => SubscriptionRef.get(settings)).pipe(
    Effect.provide(
      PollingStore.layer.pipe(
        Layer.provide(
          upgradedTestDatabase(
            "0069_quickerGitStatus",
            SqlClient.SqlClient.use((sql) =>
              sql`insert into settings (id, polling_json) values (1, ${JSON.stringify(polling)})`.pipe(
                Effect.asVoid,
              ),
            ),
          ),
        ),
      ),
    ),
  );

test(
  "an upgrade moves the old default pace to the new one and keeps every interval someone chose",
  testEffect(() =>
    Effect.gen(function* () {
      const slower = { ...saved, watchingStatusSeconds: 120 };

      assert.deepEqual(yield* upgraded(saved), { ...saved, watchingStatusSeconds: 10 });
      assert.deepEqual(yield* upgraded(slower), slower);
    }),
  ),
);
