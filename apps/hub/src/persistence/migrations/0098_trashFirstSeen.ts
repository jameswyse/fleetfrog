import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

const decodeMachines = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      trash_json: Schema.fromJsonString(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
    }),
  ),
);

export const trashFirstSeen = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const firstSeenAt = DateTime.formatIso(yield* DateTime.now);

  const machines = yield* sql`select id, trash_json from machines where trash_json <> '[]'`.pipe(
    Effect.flatMap(decodeMachines),
  );

  for (const { id, trash_json } of machines) {
    const trash = JSON.stringify(trash_json.map((item) => ({ ...item, firstSeenAt })));

    yield* sql`update machines set trash_json = ${trash} where id = ${id}`;
  }
});
