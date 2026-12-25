import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { visibleText } from "../../library/visibleText.ts";

const decodePages = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ save: Schema.String, position: Schema.Int, path: Schema.String })),
);

const decodeBody = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ body: Schema.String })]),
);

export const libraryVisibleText = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table library_files add column visible_text text`;

  const pages = yield* sql`select save_id as save,position,path from library_files
    where body is not null and path ~* '\\.html?$'`.pipe(Effect.flatMap(decodePages));

  for (const { save, position, path } of pages) {
    const page = sql`save_id=${save} and position=${position}`;

    const [{ body }] = yield* sql`select body from library_files where ${page}`.pipe(
      Effect.flatMap(decodeBody),
    );

    yield* sql`update library_files set visible_text=${visibleText(path, body)} where ${page}`;
  }
});
