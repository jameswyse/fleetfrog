import { Console, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { requireStoppedHub } from "../installation/requireStoppedHub.ts";

export const forgetFiles = SqlClient.SqlClient.use((sql) =>
  sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`update library_storage set claimed=false`;
      yield* sql`delete from library_versions where number is null`;
      yield* sql`delete from library_items where last_version=0`;
      yield* sql`delete from library_removals`;
      yield* sql`update library_files set missing=true`;
    }),
  ),
);

export const emptyLibrary = requireStoppedHub.pipe(
  Effect.andThen(forgetFiles),
  Effect.andThen(
    Console.log(
      "The Library is ready for new files. Everything saved before stays listed, but without its files. Start the hub with docker compose up -d --wait.",
    ),
  ),
  Effect.withSpan("Library.emptyLibrary"),
);
