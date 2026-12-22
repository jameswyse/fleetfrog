import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { readDirectory } from "../../projects/projectDirectory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const [first, second] = [UserId.make(randomUUID()), UserId.make(randomUUID())];

const group = (name: string) => ({
  id: randomUUID(),
  name,
  color: "teal" as const,
  icon: "server",
});

const [work, attic, home] = [group("Work"), group("attic"), group("Home")];

const upgrade = upgradedTestDatabase(
  "0022_projectGroupOrder",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    for (const [owner, email] of [
      [first, "first@example.test"],
      [second, "second@example.test"],
    ] as const) {
      yield* sql`insert into users (id, email, display_name, role, created_at)
        values (${owner}, ${email}, 'Owner', 'admin', '2026-01-01T00:00:00.000Z')`;
    }

    yield* sql`insert into directory_groups ${sql.insert([
      { owner: first, ...work },
      { owner: second, ...work },
      { owner: first, ...attic },
      { owner: first, ...home },
    ])}`;
  }),
);

test(
  "an upgrade keeps each owner's project groups in the order they were shown, by name",
  testEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual((yield* readDirectory(first))?.groups, [attic, home, work]);
      assert.deepEqual((yield* readDirectory(second))?.groups, [work]);
    }).pipe(Effect.provide(upgrade)),
  ),
);
