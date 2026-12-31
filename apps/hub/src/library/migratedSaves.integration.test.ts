import { createHash, randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
import { openFromLibrary } from "./openEntry.ts";
import {
  limitedTo,
  orchard,
  organize,
  owner,
  saveItem,
  undo,
  upgradedLibrary,
} from "./testTree.ts";

interface OldSave {
  readonly files: Readonly<Record<string, string>>;
  readonly trashed?: true;
}

const site: readonly OldSave[] = [
  { files: { "index.html": "Home", "css/old.css": "Old", "beds.html": "Beds" } },
  { files: { "index.html": "Home 2", "beds.html": "Beds", "hush.html": "Hush" }, trashed: true },
  { files: { "index.html": "Home 2", "beds.html": "Beds 2", "map.png": "Map" } },
  { files: { "index.html": "Home 3", "css/old.css": "Old" } },
  { files: { "index.html": "Home 4", "late.html": "Late" }, trashed: true },
];

interface OldItem {
  readonly id: string;
  readonly title: string;
  readonly trashed: boolean;
  readonly saves: readonly OldSave[];
}

const website = randomUUID();
const grew = randomUUID();
const loose = randomUUID();

const items: readonly OldItem[] = [
  { id: loose, title: "Notes", trashed: false, saves: [{ files: { "notes.md": "Separate" } }] },
  { id: website, title: "Site", trashed: false, saves: site },
  { id: randomUUID(), title: "Thrown away", trashed: true, saves: site },
  {
    id: grew,
    title: "Grew",
    trashed: false,
    saves: [{ files: { "a.md": "One" } }, { files: { "b.md": "Two", "c.md": "Three" } }],
  },
];

const Readings = Schema.mutable(
  Schema.Array(
    Schema.Struct({
      item: Schema.String,
      version: Schema.Int,
      paths: Schema.mutable(Schema.Array(Schema.String)),
    }),
  ),
);

const decodeReadings = Schema.decodeUnknownEffect(Readings);
let readBefore: typeof Readings.Type = [];

const saveInEarlierVersion = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  for (const { id, title, trashed, saves } of items) {
    yield* sql`insert into library_items(id,owner,project_id,title,last_version,trashed_at)
      values (${id},${owner},${orchard},${title},${saves.length},
        case when ${trashed} then now()-interval '31 days' end)`;

    for (const [index, { files, trashed: binned = false }] of saves.entries()) {
      const save = randomUUID();
      yield* sql`insert into library_versions
          (save_id,item_id,number,expected,request,new_title,kind,lead,saved_at,trashed_at)
        values (${save},${id},${index + 1},${index},${save},${index === 0 ? title : null},
          'website',0,now(),case when ${binned} then now()-interval '1 day' end)`;

      for (const [position, [path, body]] of Object.entries(files).entries()) {
        yield* sql`insert into library_files(save_id,position,path,size,sha256,received,body)
          values (${save},${position},${path},${body.length},
            ${createHash("sha256").update(body).digest("hex")},true,${body})`;
      }
    }
  }

  readBefore = yield* sql`select i.id as item,v.number as version,
      json_agg(f.path order by f.position) as paths
    from library_items i join library_versions v on v.item_id=i.id
      join library_files f on f.save_id=v.save_id
    where i.trashed_at is null and v.trashed_at is null
    group by i.id,v.number order by i.id,v.number`.pipe(
    Effect.flatMap(decodeReadings),
    Effect.orDie,
  );
});

const readNow = Effect.gen(function* () {
  const readings = yield* Effect.forEach(items, ({ id, saves }) =>
    Effect.forEach(saves, (_, index) =>
      openFromLibrary({ id, version: index + 1 }).pipe(
        limitedTo(orchard),
        Effect.map(({ shown }) => [
          { item: id, version: index + 1, paths: shown?.files.map(({ path }) => path) ?? [] },
        ]),
        Effect.catchTags({
          LibraryItemMissing: () => Effect.succeed([]),
          LibraryVersionMissing: () => Effect.succeed([]),
        }),
      ),
    ),
  );

  return readings
    .flat(2)
    .toSorted((a, b) => (a.item === b.item ? a.version - b.version : a.item < b.item ? -1 : 1));
});

const keptFiles = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select v.item_id as file,v.number,v.body,count(s.path)::integer as copies
    from library_versions v join library_items i on i.id=v.item_id
      left join library_stored_files s on s.version_id=v.id
    where not i.is_folder group by v.id order by v.item_id,v.number`;
});

const rolledBack = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const sql = yield* SqlClient.SqlClient;
  const results: A[] = [];

  yield* effect.pipe(
    Effect.tap((value) =>
      Effect.sync(() => {
        results.push(value);
      }),
    ),
    Effect.andThen(Effect.fail("roll back" as const)),
    sql.withTransaction,
    Effect.catchIf(
      (error) => error === "roll back",
      () => Effect.void,
    ),
  );

  return results;
});

test(
  "a limited client reads the same old saves after the upgrade, before and after the first clean-up",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.equal(readBefore.length, 6);
      assert.deepEqual(yield* readNow, readBefore);

      yield* eraseExpired;
      assert.deepEqual(yield* readNow, readBefore);

      yield* organize({ _tag: "Restore", id: website, version: 5 });
      const { shown } = yield* openFromLibrary({ id: website }).pipe(limitedTo(orchard));
      assert.deepEqual(
        shown?.files.map(({ path }) => path),
        ["index.html", "late.html"],
      );
    }).pipe(Effect.provide(upgradedLibrary(saveInEarlierVersion))),
  ),
);

test(
  "deleting any version for good takes the same files whether or not the upgrade knew what left them out",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const forget = sql`update library_items set left_out_of=null where released`;
      const everything = yield* keptFiles;

      const erase = Effect.fnUntraced(function* (numbers: readonly number[]) {
        for (const version of numbers) {
          const isTrashed = site[version - 1]?.trashed ?? false;

          if (!isTrashed) {
            yield* organize({ _tag: "Trash", id: website, version });
          }

          yield* eraseFromLibrary({ item: website, version });
        }

        return yield* keptFiles;
      });

      for (const numbers of [[1], [2], [3], [4], [5], [1, 3], [3, 1], [2, 5, 1], [4, 5]]) {
        const known = yield* rolledBack(erase(numbers));
        const unknown = yield* rolledBack(forget.pipe(Effect.andThen(erase(numbers))));
        assert.deepEqual(known, unknown);
        assert.equal(known.length, 1);
      }

      assert.deepEqual(yield* keptFiles, everything);
    }).pipe(Effect.provide(upgradedLibrary(saveInEarlierVersion))),
  ),
);

test(
  "a migrated file outlives a restore and its undo while any save still lists it",
  liveEffect(() =>
    Effect.gen(function* () {
      const contents = keptFiles.pipe(
        Effect.map((files) => files.map(({ body }) => body).filter((body) => body === "One")),
      );

      const { change } = yield* organize({ _tag: "RestoreVersion", id: grew, version: 1 });
      yield* undo(change);

      const listing = Effect.gen(function* () {
        const { versions } = yield* openFromLibrary({ id: grew });

        const listed = yield* Effect.forEach(versions, ({ version }) =>
          openFromLibrary({ id: grew, version }).pipe(
            Effect.map(({ shown }) =>
              shown?.files.some(({ path }) => path === "a.md") ? [version] : [],
            ),
          ),
        );

        return listed.flat().toSorted((a, b) => a - b);
      });

      assert.deepEqual(yield* listing, [1, 3]);

      for (const [version, left] of [
        [1, ["One"]],
        [3, []],
      ] as const) {
        yield* organize({ _tag: "Trash", id: grew, version });
        assert.deepEqual(yield* contents, ["One"]);
        yield* eraseFromLibrary({ item: grew, version });
        assert.deepEqual(yield* contents, [...left]);
      }
    }).pipe(Effect.provide(upgradedLibrary(saveInEarlierVersion))),
  ),
);

const trashedLeftOut = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select i.name,i.released,i.left_out_of=${grew} as "isMarked",
      i.trashed_at>now()-interval '1 minute' as "isFresh",
      (select v.body from library_versions v where v.item_id=i.id) as body
    from library_items i where i.name='a.md'`;
});

const age = Effect.fnUntraced(function* (days: number) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update library_items set trashed_at=trashed_at-make_interval(days=>${days})`;
  yield* sql`update library_versions set trashed_at=trashed_at-make_interval(days=>${days})`;
});

const restoreMigratedFile = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const [file] = yield* sql`select id from library_items where name='a.md'`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))),
  );

  assert(file);

  const { change } = yield* organize({
    _tag: "RestoreVersion",
    id: file.id,
    version: 1,
    to: { project: orchard },
  });

  assert.deepEqual(yield* trashedLeftOut, [
    { name: "a.md", released: false, isMarked: null, isFresh: null, body: "One" },
  ]);

  return change;
});

const inTrash = { name: "a.md", released: false, isMarked: true, isFresh: true, body: "One" };
const deleteFirstSave = eraseFromLibrary({ item: grew, version: 1 });
const trashFirstSave = organize({ _tag: "Trash", id: grew, version: 1 });

test(
  "undoing the return of a migrated file gives it 30 days in the Trash, then hides it while a save lists it",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* trashedLeftOut, [{ ...inTrash, released: true, isFresh: null }]);

      yield* undo(yield* restoreMigratedFile);
      assert.deepEqual(yield* trashedLeftOut, [inTrash]);
      assert.deepEqual(yield* readNow, readBefore);

      yield* age(29);
      yield* eraseExpired;
      assert.deepEqual(yield* trashedLeftOut, [{ ...inTrash, isFresh: false }]);

      yield* age(2);
      yield* eraseExpired;
      assert.deepEqual(yield* trashedLeftOut, [{ ...inTrash, released: true, isFresh: null }]);
      assert.deepEqual(yield* readNow, readBefore);

      yield* trashFirstSave;
      yield* deleteFirstSave;
      assert.deepEqual(yield* trashedLeftOut, []);
    }).pipe(Effect.provide(upgradedLibrary(saveInEarlierVersion))),
  ),
);

test(
  "a migrated file keeps its own 30 days when the only save listing it went to the Trash before the undo",
  liveEffect(() =>
    Effect.gen(function* () {
      const change = yield* restoreMigratedFile;
      yield* trashFirstSave;
      yield* undo(change);
      yield* deleteFirstSave;
      assert.deepEqual(yield* trashedLeftOut, [inTrash]);

      yield* age(29);
      yield* eraseExpired;
      assert.deepEqual(yield* trashedLeftOut, [{ ...inTrash, isFresh: false }]);

      yield* age(2);
      yield* eraseExpired;
      assert.deepEqual(yield* trashedLeftOut, []);
    }).pipe(Effect.provide(upgradedLibrary(saveInEarlierVersion))),
  ),
);

test(
  "a migrated file goes with the only save listing it when that save went to the Trash after the undo",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* undo(yield* restoreMigratedFile);
      yield* trashFirstSave;
      assert.deepEqual(yield* trashedLeftOut, [inTrash]);

      yield* deleteFirstSave;
      assert.deepEqual(yield* trashedLeftOut, []);
    }).pipe(Effect.provide(upgradedLibrary(saveInEarlierVersion))),
  ),
);

test(
  "erasing an upgraded folder save frees its own files but keeps a migrated file that joined later",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* eraseExpired;
      yield* organize({ _tag: "Move", id: loose, to: { folder: grew } });
      yield* saveItem(
        { "notes.md": "Revised" },
        { _tag: "Version", item: loose, expectedVersion: 1 },
      );

      for (const version of [1, 3]) {
        yield* organize({ _tag: "Trash", id: grew, version });
        yield* eraseFromLibrary({ item: grew, version });
      }

      const remaining = yield* keptFiles;
      assert.deepEqual(
        remaining.filter(({ file }) => file === loose).map(({ body }) => body),
        ["Separate", "Revised"],
      );
      assert.equal(
        remaining.some(({ body }) => body === "One"),
        false,
      );
    }).pipe(Effect.provide(upgradedLibrary(saveInEarlierVersion))),
  ),
);
