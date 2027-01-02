import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const machineLibraryFolders = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column library_folders text[]`;
});
