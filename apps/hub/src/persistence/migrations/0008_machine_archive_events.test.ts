import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../../activity/activityStore.ts";
import { upgradedTestDatabase } from "./upgradedTestDatabase.ts";

const MigratedDatabase = upgradedTestDatabase(
  "0008",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const machine = (id: string, pairedAt: string, prettyName: string) => ({
      id,
      token_hash: id,
      info_json: JSON.stringify({ hostname: `${id}.local`, prettyName }),
      discovery_roots_json: "[]",
      paired_at: pairedAt,
    });

    yield* sql`insert into machines ${sql.insert([
      machine("aaaaaaaa-0000-4000-8000-000000000000", "2026-09-26T09:00:00.000Z", "Studio"),
      machine("bbbbbbbb-0000-4000-8000-000000000000", "2026-09-27T04:00:00.000Z", "Laptop"),
    ])}`;
    yield* sql`insert into hub_events ${sql.insert({
      at: "2026-09-27T02:57:12.876Z",
      machine_id: null,
      event_json: JSON.stringify({ _tag: "ArchiveFolderChanged", folder: "~/Projects/Archive" }),
    })}`;
  }),
);

const TestStore = ActivityStore.layer.pipe(Layer.provide(MigratedDatabase));

test(
  "gives each machine paired at the time its own hub-wide Archive folder change",
  testEffect(() =>
    Effect.gen(function* () {
      const store = yield* ActivityStore;

      const page = yield* store.activity({
        filter: { machineIds: [], repositoryKeys: [], outcomes: [] },
        limit: 10,
      });

      assert.deepEqual(
        page.entries.map((entry) => (entry._tag === "Event" ? entry.event : entry)),
        [
          {
            _tag: "ArchiveFolderChanged",
            machineId: MachineId.make("aaaaaaaa-0000-4000-8000-000000000000"),
            machineName: "Studio",
            folder: "~/Projects/Archive",
          },
        ],
      );
    }).pipe(Effect.provide(TestStore)),
  ),
);
