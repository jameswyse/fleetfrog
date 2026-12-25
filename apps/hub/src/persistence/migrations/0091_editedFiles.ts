import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const editedFiles = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create function edited_file_names(details jsonb) returns text[]
    language sql immutable parallel safe as $$
      select coalesce(array_agg(distinct substring(file->>'path' from '[^/]*$')),'{}')
      from jsonb_array_elements(details->'files') file
    $$`;
  yield* sql`create index history_activity_by_edited_file
    on history_activity using gin (edited_file_names(details)) with (fastupdate=off)
    where kind='tool' and details->'files' is not null`;
});
