import { Cache, Duration, Effect, Exit, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { resolvedTimeZone } from "@fleetfrog/protocol/domain/usage";

const decodeNames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ name: Schema.String })),
);

export const databaseTimeZones = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return yield* Cache.makeWith(
    Effect.fnUntraced(function* (requested: string) {
      const zone = resolvedTimeZone(requested);

      const names = yield* sql`select name from pg_timezone_names
        order by name=${requested} desc`.pipe(Effect.flatMap(decodeNames));

      const known = names.find(({ name }) => resolvedTimeZone(name) === zone);

      return known?.name ?? requested;
    }),
    {
      capacity: 100,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
});
