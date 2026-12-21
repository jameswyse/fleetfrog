import { Effect } from "effect";
import { SqlError, type SqlClient } from "effect/sql";

export function testLostCommit(
  sql: SqlClient.SqlClient,
  committed: Effect.Effect<readonly unknown[], SqlError.SqlError>,
) {
  let lost = false;

  const withTransaction: typeof sql.withTransaction = (effect) =>
    sql.withTransaction(effect).pipe(
      Effect.tap(
        Effect.gen(function* () {
          if (!lost && (yield* committed).length) {
            lost = true;

            return yield* new SqlError.SqlError({
              reason: new SqlError.ConnectionError({
                cause: new Error("Connection lost"),
                operation: "COMMIT",
              }),
            });
          }

          return undefined;
        }),
      ),
    );

  return Object.assign(sql.bind(undefined), sql, { withTransaction });
}
