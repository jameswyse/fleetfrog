import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { Alerts } from "../../alerts/alerts.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0145_alertsTurnedOff",
  SqlClient.SqlClient.use(
    (sql) => sql`insert into alerts (id,condition,subject,level,title,detail,path,started_at)
      values ('dddddddd-0000-4000-8000-000000000001','integration-not-working','fly','critical',
        'Fly.io refused the token','Out of date','/settings/fly','2026-12-01')`,
  ),
);

test(
  "an upgraded hub keeps its alerts, and an earlier one can be turned off",
  liveEffect(() =>
    Alerts.use(({ state, turn }) =>
      Effect.gen(function* () {
        const reader = { role: "admin", signedIn: true } as const;
        const title = "Fly.io refused the token";
        assert.match(yield* state(reader), { active: [{ title }], turnedOff: [] });

        yield* turn(
          reader,
          { condition: "integration-not-working", subject: "fly", on: false },
          () => Effect.void,
        );
        assert.match(yield* state(reader), { active: [], turnedOff: [{ subject: "fly", title }] });
      }),
    ).pipe(Effect.provide(Alerts.layer.pipe(Layer.provide(upgrade)))),
  ),
);
