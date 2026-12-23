import { Cache, DateTime, Duration, Effect, Exit, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

const decodeNames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.String })),
);

export const databaseTimeZones = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return yield* Cache.makeWith(
    Effect.fnUntraced(function* (requested: string) {
      const zone = DateTime.zoneMakeNamedUnsafe(requested);

      const names = yield* sql`select name from pg_timezone_names
        order by name=${requested} desc`.pipe(Effect.flatMap(decodeNames));

      const known = names.find(({ name }) => Option.contains(DateTime.zoneMakeNamed(name), zone));

      return known?.name ?? requested;
    }),
    {
      capacity: 100,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
});
