import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const recordedVersions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_records add column library_item uuid,
    add column library_version integer,
    add check ((library_item is null)=(library_version is null))`;
  yield* sql`create index project_records_library on project_records(library_item,library_version)
    where library_item is not null`;
});
