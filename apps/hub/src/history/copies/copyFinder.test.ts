import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { DisposableClient } from "../../persistence/database.ts";
import { withoutNestedLoops } from "./copyFinder.ts";

const decodeSetting = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ nested: Schema.String })]),
);

const nestedLoops = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const [{ nested }] = yield* sql`select current_setting('enable_nestloop') as nested`.pipe(
    Effect.flatMap(decodeSetting),
  );

  return nested;
});

test(
  "a comparison turns nested loops off for itself and not for the rest of its transaction",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const seen = yield* Effect.gen(function* () {
        const during = yield* withoutNestedLoops(nestedLoops);
        const after = yield* nestedLoops;
        yield* Effect.flip(withoutNestedLoops(Effect.fail("stopped")));

        return { during, after, afterFailure: yield* nestedLoops };
      }).pipe(sql.withTransaction);

      assert.deepEqual(seen, { during: "off", after: "on", afterFailure: "on" });
    }).pipe(Effect.provide(DisposableClient)),
  ),
);
