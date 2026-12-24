import { Array, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { SearchIndexer } from "./searchIndexer.ts";
import { common, header, line, setup } from "./testHistory.ts";

const decodePages = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ pages: Schema.Int })]),
);

const takeUnindexedPages = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const [{ pages }] = yield* sql`
    select gin_clean_pending_list('history_search')::integer as pages`.pipe(
    Effect.flatMap(decodePages),
  );

  return pages;
});

const stillIndexing = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const running = yield* sql`
    select 1 from pg_stat_activity
    where datname=current_database() and pid<>pg_backend_pid()
      and state='active' and query like '%gin_clean_pending_list%'`;

  return running.length > 0;
});

const batchBytes = 220_000;
const pieceBytes = 4000;

const reply = line({
  ...common,
  kind: "assistant",
  body: Array.makeBy(batchBytes / 10, (index) => `pear ${index}`)
    .join(" ")
    .slice(0, batchBytes),
});

test(
  "a long upload waits while its text is added to the search index",
  testEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, position: beginning, database } = yield* setup;
      const target = 100;
      let position = beginning;

      const upload = Effect.fnUntraced(function* (text: string) {
        const pieces = Array.makeBy(Math.ceil(text.length / pieceBytes), (index) =>
          text.slice(index * pieceBytes, (index + 1) * pieceBytes),
        );

        const stored = yield* history.append(machineId, { ...key, position, target, pieces });
        assert(stored._tag === "Position");
        position = stored.position;
      });

      yield* upload(header);

      const unindexedAfter = Effect.fnUntraced(function* (batches: number) {
        yield* Effect.repeat(upload(reply), { times: batches - 1 });
        assert.equal(yield* stillIndexing.pipe(Effect.provide(database)), false);

        return yield* takeUnindexedPages.pipe(Effect.provide(database));
      });

      assert(yield* unindexedAfter(10));
      assert.equal(yield* unindexedAfter(5), 0);
      assert(yield* unindexedAfter(1));
    }),
  ),
);

const storeText = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { textAdded } = yield* SearchIndexer;

  return Effect.fnUntraced(function* (bytes: number) {
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,details)
      select owner,session,events,'assistant','A pear tree','{}' from history_sessions`;
    yield* sql`update history_sessions set events=events+1`;
    yield* textAdded(bytes);
  });
});

test(
  "what an upload or a linked record leaves is indexed once no more arrives",
  testEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { indexAfterPause } = yield* SearchIndexer;
      const owner = "5f0c8f9e-52a5-4d0c-9d51-0a4b1c7de0a1";
      yield* sql`insert into users ${sql.insert({
        id: owner,
        email: "gardener@example.test",
        display_name: "Gardener",
        role: "admin",
        created_at: "2026-06-03T10:00:00.000Z",
      })}`;
      yield* sql`insert into history_sessions(owner,session) values(${owner},gen_random_uuid())`;
      yield* indexAfterPause;

      const store = yield* storeText;
      yield* store(1000);
      yield* indexAfterPause;
      yield* store(1000);
      yield* indexAfterPause;
      assert(yield* takeUnindexedPages);

      yield* store(1000);
      yield* indexAfterPause;
      yield* indexAfterPause;
      assert.equal(yield* takeUnindexedPages, 0);

      yield* sql`update history_events set record_receipts=array['receipt'] where ordinal=0`;
      yield* indexAfterPause;
      yield* indexAfterPause;
      assert.equal(yield* takeUnindexedPages, 0);
    }).pipe(Effect.provide(SearchIndexer.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);
