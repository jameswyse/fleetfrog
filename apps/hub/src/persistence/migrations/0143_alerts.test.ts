import { DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { Alerts } from "../../alerts/alerts.ts";
import { testAnswer } from "../../alerts/testAlerts.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0143_alerts",
  SqlClient.SqlClient.use((sql) => sql`insert into settings(id) values (1)`),
);

test(
  "an upgraded hub starts without alerts and can keep new ones",
  liveEffect(() =>
    Alerts.use(({ current, settle }) =>
      Effect.gen(function* () {
        const reader = { role: "admin", signedIn: true } as const;
        assert.deepEqual(yield* current(reader), []);
        yield* settle([testAnswer("fly", { since: DateTime.makeUnsafe(0) })]);
        assert.match(yield* current(reader), [
          { title: "fly isn't working", level: "critical", startedAt: DateTime.makeUnsafe(0) },
        ]);
      }),
    ).pipe(Effect.provide(Alerts.layer.pipe(Layer.provide(upgrade)))),
  ),
);
