import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { openFromLibrary } from "./openEntry.ts";
import { barn, limitedTo, newFolder, orchard, save, treeLibrary } from "./testTree.ts";

test(
  "opening a file describes it as it was at one moment, whatever is saved meanwhile",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { files } = yield* save({ "a.txt": "Shared" }, { into: { project: orchard } });
      const [file] = files;
      assert(file);
      const elsewhere = yield* newFolder("Private", { in: { project: barn } });

      const locked = yield* Deferred.make<void>();

      const opening = yield* Deferred.await(locked).pipe(
        Effect.andThen(openFromLibrary({ id: file.id })),
        limitedTo(orchard),
        Effect.forkChild,
      );

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`lock table library_previews in access exclusive mode`;
          yield* Deferred.succeed(locked, undefined);

          yield* sql`select 1 from pg_locks where not granted
            and database=(select oid from pg_database where datname=current_database())
            and relation='library_previews'::regclass`.pipe(
            Effect.repeat({ until: (waiting) => waiting.length > 0 }),
          );

          yield* sql`update library_items set parent_id=${elsewhere} where id=${file.id}`;
          yield* sql`update library_versions set path='private.txt' where item_id=${file.id}`;
        }),
      );

      assert.match(yield* Fiber.join(opening), {
        entry: { path: ["Orchard"] },
        shown: { files: [{ path: "a.txt" }] },
      });
      assert.equal(
        (yield* Effect.flip(openFromLibrary({ id: file.id }).pipe(limitedTo(orchard))))._tag,
        "LibraryItemMissing",
      );
    }).pipe(Effect.provide(treeLibrary)),
  ),
);
