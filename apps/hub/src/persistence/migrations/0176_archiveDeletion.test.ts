import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { archiveEntries } from "../../agents/sharedArchives.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const id = "00000000-0000-4000-8000-000000000001";

const saved = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const record = {
    id,
    share: id,
    originalPath: "/work/pear",
    archivedAt: "2026-06-01T12:00:00.000Z",
    review: {
      beforeBytes: 8,
      keptBytes: 8,
      files: 1,
      excluded: [],
      kept: [],
      fingerprint: "a".repeat(64),
    },
    filesHash: "b".repeat(64),
    bundleHash: "c".repeat(64),
    storedBytes: 10,
  };

  yield* sql`insert into shared_archives values (${id},'run',${id},'desk',${id},${JSON.stringify(record)},now())`;
});

test(
  "existing saved copies are still available after adding archive deletion",
  liveEffect(() =>
    Effect.gen(function* () {
      const [entry] = yield* archiveEntries(yield* SqlClient.SqlClient);
      assert.equal(entry?.record.id, id);
      assert.equal(entry?.deleting, undefined);
    }).pipe(Effect.provide(upgradedTestDatabase("0176_archiveDeletion", saved))),
  ),
);
