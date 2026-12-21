import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPollingSettings } from "@fleetfrog/protocol/domain/polling";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PollingStore } from "../../settings/pollingStore.ts";
import { upgradedTestDatabase } from "./upgradedTestDatabase.ts";

const polling = PollingStore.use(({ settings }) => SubscriptionRef.get(settings));

test(
  "an upgrade keeps saved polling intervals",
  testEffect(() =>
    Effect.gen(function* () {
      const saved = { ...defaultPollingSettings, discoverySeconds: 600 };

      const database = upgradedTestDatabase(
        "0015_optionalPolling",
        SqlClient.SqlClient.use((sql) =>
          sql`insert into settings (id, polling_json) values (1, ${JSON.stringify(saved)})`.pipe(
            Effect.asVoid,
          ),
        ),
      );

      assert.deepEqual(
        yield* polling.pipe(Effect.provide(PollingStore.layer.pipe(Layer.provide(database)))),
        saved,
      );
    }),
  ),
);

test(
  "a hub upgraded before its first save can store other settings and read the polling defaults",
  testEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into settings (id) values (1)`;
      assert.deepEqual(
        yield* polling.pipe(Effect.provide(PollingStore.layer)),
        defaultPollingSettings,
      );
    }).pipe(Effect.provide(upgradedTestDatabase("0015_optionalPolling", Effect.void))),
  ),
);
