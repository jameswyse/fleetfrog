import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { everyActivity } from "@fleetfrog/protocol/domain/activity";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../../activity/activityStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const ada = UserId.make(randomUUID());
const linus = UserId.make(randomUUID());
const machine = { machineId: randomUUID(), machineName: 'Studio "_tag":"AccountCreated"' };

const events = [
  { _tag: "MachinePaired", ...machine },
  { _tag: "MachineRemoved", ...machine },
  { _tag: "MachineRenamed", machineId: machine.machineId, from: "a", to: "b" },
  { _tag: "DiscoveryRootsChanged", ...machine, roots: ["/src"] },
  { _tag: "PollingChanged", patch: { githubSeconds: 420 } },
  { _tag: "IntegrationsChanged" },
  { _tag: "CleanupChanged", change: { _tag: "Replaced", ignoredBranches: ["re\0lease"] } },
  { _tag: "ArchiveFolderChanged", ...machine, folder: null },
  { _tag: "RepositoryFolderCreated", ...machine, path: "/src" },
];

const upgrade = upgradedTestDatabase(
  "0037_auditLog",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    for (const [index, event] of events.entries()) {
      const actor = index === 0 ? null : JSON.stringify({ userId: ada, name: "A\0da" });
      yield* sql`insert into hub_events(at,event_json,actor_json)
        values (${`2026-01-0${index + 1}T00:00:00.000Z`},${JSON.stringify(event)},${actor})`;
    }

    yield* sql`insert into action_batches(id,kind,scope_json,requested_at,finished_at,requested_by_json)
      values (${randomUUID()},'Fetch','{"_tag":"All"}','2026-02-01T00:00:00.000Z',
        '2026-02-01T00:00:01.000Z',${JSON.stringify({ userId: ada, name: "Ada" })})`;
  }),
);

test(
  "everything recorded before the upgrade stays visible to everyone and can be filtered",
  testEffect(() =>
    Effect.gen(function* () {
      const store = yield* ActivityStore;

      const read = (filter: Partial<typeof everyActivity>) =>
        store
          .activity({
            reader: { userId: linus, role: "user" },
            filter: { ...everyActivity, ...filter },
            limit: 20,
          })
          .pipe(
            Effect.map(({ entries }) =>
              entries.map((entry) => (entry._tag === "Event" ? entry.event._tag : "Git")),
            ),
          );

      const newestFirst = events.map(({ _tag }) => _tag).toReversed();
      assert.deepEqual<unknown>(yield* read({}), ["Git", ...newestFirst]);
      assert.deepEqual<unknown>(yield* read({ userIds: [ada] }), [
        "Git",
        ...newestFirst.slice(0, -1),
      ]);
      assert.deepEqual(yield* read({ userIds: [linus] }), []);
      assert.deepEqual(yield* read({ kinds: ["Settings"] }), [
        "CleanupChanged",
        "IntegrationsChanged",
        "PollingChanged",
      ]);
    }).pipe(Effect.provide(ActivityStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
