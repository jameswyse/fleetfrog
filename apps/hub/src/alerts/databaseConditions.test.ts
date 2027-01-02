import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { visibleConditions } from "@fleetfrog/protocol/domain/alert";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { databaseAnswers, readSortingRules, rebuildGuide } from "./databaseConditions.ts";

const asked = { condition: "database-indexes-out-of-date", subject: "database" } as const;

test("indexes built with other sorting rules raise an alert that links to the guide", () => {
  assert.match(databaseAnswers({ builtWith: "2.36", current: "2.41" }), [
    {
      ...asked,
      state: "holds",
      title: "The database's indexes are out of date",
      detail:
        "PostgreSQL's rules for sorting text changed from version 2.36 to 2.41, so the hub can miss or duplicate records until you rebuild the indexes",
      fixPath: rebuildGuide,
    },
  ]);
});

test("the alert shows on a hub with sign-in off", () => {
  assert(visibleConditions({ signedIn: false }).includes(asked.condition));
});

test("matching rules, or a database that records no version, raise nothing", () => {
  const clear = [{ ...asked, state: "clear" as const }];

  assert.deepEqual(databaseAnswers({ builtWith: "2.41", current: "2.41" }), clear);
  assert.deepEqual(databaseAnswers({ builtWith: null, current: "2.41" }), clear);
  assert.deepEqual(databaseAnswers({ builtWith: "2.41", current: null }), clear);
});

const decodeName = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ name: Schema.String })]),
);

test(
  "a new database's indexes match its sorting rules, and the guide's statements keep them matching",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { current } = yield* readSortingRules;
      assert(current !== null);
      assert.deepEqual(yield* readSortingRules, { builtWith: current, current });

      const [{ name }] = yield* sql`select current_database() as name`.pipe(
        Effect.flatMap(decodeName),
      );

      yield* sql.unsafe("reindex database");
      yield* sql.unsafe(`alter database "${name}" refresh collation version`);
      assert.deepEqual(yield* readSortingRules, { builtWith: current, current });
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
