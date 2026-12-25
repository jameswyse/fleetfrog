import { Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AutomationStore } from "../../settings/automationStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0095_emptyTrash",
  SqlClient.SqlClient.use(
    (sql) => sql`insert into settings(id, automation_json) values (1, '{"updateAgents":true}')`,
  ),
);

test(
  "an upgraded hub keeps updating agents and leaves the trash alone",
  liveEffect(() =>
    Effect.gen(function* () {
      const { settings } = yield* AutomationStore;

      assert.deepEqual(yield* SubscriptionRef.get(settings), {
        updateAgents: true,
        emptyTrashDays: null,
      });
    }).pipe(Effect.provide(AutomationStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
