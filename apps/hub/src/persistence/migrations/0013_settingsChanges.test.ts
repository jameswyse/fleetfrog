import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { everyActivity } from "@fleetfrog/protocol/domain/activity";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../../activity/activityStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const polling = {
  idleStatusSeconds: 60,
  watchingStatusSeconds: 10,
  discoverySeconds: 600,
  githubSeconds: 420,
};

const ignoredBranches = ["main", "re\0lease"];

const database = upgradedTestDatabase(
  "0013_settingsChanges",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into hub_events (at, event_json) values
    ('2026-01-01T00:00:00.000Z', ${JSON.stringify({ _tag: "PollingChanged", polling })}),
    ('2026-01-02T00:00:00.000Z', ${JSON.stringify({ _tag: "CleanupChanged", cleanup: { ignoredBranches } })})`;
  }),
);

test(
  "activity retains the settings written by earlier whole-record saves",
  testEffect(() =>
    Effect.gen(function* () {
      const store = yield* ActivityStore;

      const page = yield* store.activity({
        reader: { userId: null, role: "admin" },
        filter: everyActivity,
        limit: 2,
      });

      assert.deepEqual(
        page.entries.map((entry) => entry._tag === "Event" && entry.event),
        [
          { _tag: "CleanupChanged", change: { _tag: "Replaced", ignoredBranches } },
          { _tag: "PollingChanged", patch: polling },
        ],
      );
    }).pipe(Effect.provide(ActivityStore.layer.pipe(Layer.provide(database)))),
  ),
);
