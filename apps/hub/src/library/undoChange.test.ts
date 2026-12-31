import { randomUUID } from "node:crypto";

import { Array, Effect, Random, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { removeErased } from "./libraryUpkeep.ts";
import { filesIn, openLibrary } from "./openLibrary.ts";
import {
  barn,
  newFolder,
  orchard,
  organize,
  owner,
  save,
  saveItem,
  treeLibrary,
  undo,
} from "./testTree.ts";

import type { Layer } from "effect";

import type { OrganizeStep } from "@fleetfrog/protocol/library/libraryChanges";

interface Change {
  readonly id: string;
  readonly before: Effect.Success<typeof readable>;
  readonly isUndo: boolean;
}

type Action = Effect.Effect<void, never, Layer.Success<typeof treeLibrary>>;

const refusals = new Set([
  "LibraryFileUnexpected",
  "LibraryItemMissing",
  "LibraryRefused",
  "LibraryVersionMissing",
  "LibraryVersionOutOfDate",
]);

const attempt = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catch((error) => (refusals.has(error._tag) ? Effect.void : Effect.die(error))),
  );

const decodeTexts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ text: Schema.String })),
);

const decodeSaved = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, binned: Schema.Boolean })),
);

const decodeStored = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      item: Schema.NullOr(Schema.String),
      folder: Schema.NullOr(Schema.String),
      path: Schema.NullOr(Schema.String),
      size: Schema.Finite,
    }),
  ),
);

const readableIn = Effect.fnUntraced(function* (project: string) {
  const sql = yield* SqlClient.SqlClient;
  const reach = { owner, projects: [project] } as const;

  const found = yield* sql`with ${openLibrary(sql, reach)}
    select distinct s.body as text from items i join library_versions v on v.item_id=i.id
      cross join lateral ${filesIn(sql, reach, sql`v.id`)} s
    where not i.in_trash and v.trashed_at is null and not v.released and s.body is not null`.pipe(
    Effect.flatMap(decodeTexts),
  );

  return new Set(found.map(({ text }) => text));
});

const update = (text: string, id: string, version: number) =>
  save({ "any.txt": text }, { details: { "any.txt": { replaces: { id, version } } } });

const readable = Effect.all({ [orchard]: readableIn(orchard), [barn]: readableIn(barn) });

const textsOf = Effect.fnUntraced(function* (ids: readonly string[]) {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`with recursive inside as (
      select id from library_items where id=any(${ids}::uuid[])
      union
      select i.id from library_items i join inside f on coalesce(i.parent_id,i.last_folder)=f.id
    ), own as (select id from library_versions where item_id in (select id from inside))
    select distinct body as text from library_versions where body is not null
      and (id in (select id from own) or id in (select file_version_id from library_folder_files
        where version_id in (select id from own)))`.pipe(Effect.flatMap(decodeTexts));

  return new Set(found.map(({ text }) => text));
});

const savedVersions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with recursive binned as (
      select id from library_items where trashed_at is not null or released
      union
      select i.id from library_items i join binned b on i.parent_id=b.id
    ), listed as (
      select f.file_version_id as id,bool_and(s.trashed_at is not null) as binned
      from library_folder_files f join library_versions s on s.id=f.version_id group by 1
    )
    select v.id,(v.trashed_at is not null or v.released or v.item_id in (select id from binned)
      or coalesce(l.binned,false)) as binned
    from library_versions v left join listed l on l.id=v.id`.pipe(Effect.flatMap(decodeSaved));
});

const expire = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update library_items set trashed_at=trashed_at-interval '31 days'`;
  yield* sql`update library_versions set trashed_at=trashed_at-interval '31 days'`;
  yield* eraseExpired;
});

const sweep = Effect.gen(function* () {
  const unrelated = yield* newFolder(`Sweep ${randomUUID()}`);
  yield* organize({ _tag: "Trash", id: unrelated });
  yield* eraseFromLibrary({ item: unrelated, version: null });
});

const lostFiles = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* LibraryStorage;
  yield* removeErased;

  const stored = yield* sql`select s.item_id as item,s.folder,s.path,v.size::float8 as size
    from library_versions v left join library_stored_files s on s.version_id=v.id
    where v.path is not null`.pipe(Effect.flatMap(decodeStored));

  return yield* Effect.filter(stored, ({ item, folder, path, size }) =>
    item === null || folder === null || path === null
      ? Effect.succeed(true)
      : storage.size({ item, folder, path }).pipe(Effect.map((found) => found !== size)),
  );
});

for (const seed of ["orchard", "barn", "pond", "reeds", "gate", "lane", "hedge", "ditch"]) {
  test(
    `whatever is saved, moved, hidden, undone or deleted, nobody reads more than was shared and nothing kept is lost (${seed})`,
    liveEffect(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const site = yield* newFolder("Site", { keepTogether: true });
        const other = yield* newFolder("Other", { keepTogether: true });
        const inside = yield* newFolder("Parts", { in: { folder: site } });
        const plain = yield* newFolder("Plain");
        const beds = yield* newFolder("Beds", { in: { project: orchard } });
        const stalls = yield* newFolder("Stalls", { in: { project: barn } });
        const folders = [site, site, other, inside, plain, beds, stalls];
        const loose = [plain, beds, stalls, site];
        const files: string[] = [];
        const changes: Change[] = [];
        const steppingBack: Change[] = [];

        const pick = <Item>(items: readonly Item[]) =>
          Random.nextIntBetween(0, Math.max(items.length, 1)).pipe(
            Effect.map((index) => items[index]),
          );

        const broken = sql`
        select 'empty' as problem,i.id from library_items i
          where not i.is_folder and not i.released and not exists (select 1 from library_versions
            where item_id=i.id and trashed_at is null and not released)
        union all
        select 'unlisted',v.id from library_versions v join library_items i on i.id=v.item_id
          where i.released and not exists (select 1 from library_folder_files
            where file_version_id=v.id)
        union all
        (with recursive tree as (
            select id as top,id,'' as path from library_items where keep_together
            union all
            select t.top,i.id,t.path||'/'||i.name from library_items i join tree t on i.parent_id=t.id
            where i.trashed_at is null and i.archived_at is null and not i.released
          ), actual as (
            select t.top,substr(t.path,2) as path,(select id from library_versions
              where item_id=t.id and trashed_at is null and not released
              order by number desc limit 1) as version
            from tree t join library_items i on i.id=t.id and not i.is_folder
          ), listed as (
            select s.item_id as top,f.path,f.file_version_id as version
            from (select distinct on (item_id) item_id,id from library_versions
              where item_id in (select id from library_items where keep_together)
                and trashed_at is null order by item_id,number desc) s
              join library_folder_files f on f.version_id=s.id
          )
          select 'list',top from (
            (select * from actual except select * from listed)
            union all (select * from listed except select * from actual)) differing)`;

        for (let step = 0; step < 40; step += 1) {
          const id = yield* pick(files);
          const folder = (yield* pick(folders)) ?? site;
          const kept = (yield* pick([site, other])) ?? site;
          const version = yield* Random.nextIntBetween(1, 12);
          const past = yield* pick(changes);
          const outer = (yield* pick(loose)) ?? plain;
          const project = (yield* pick([orchard, barn])) ?? barn;
          const made = randomUUID();

          const steps: readonly OrganizeStep[] =
            id === undefined
              ? []
              : [
                  { _tag: "Move", id, to: { folder } },
                  { _tag: "Rename", id, name: `r${step}.txt` },
                  { _tag: "Trash", id },
                  { _tag: "Restore", id },
                  { _tag: "Pin", id, pinned: version % 2 === 0 },
                  { _tag: "Archive", id },
                  { _tag: "Unarchive", id },
                  { _tag: "Trash", id, version: 1 + (version % 3) },
                  { _tag: "Restore", id, version: 1 + (version % 3) },
                  { _tag: "RestoreVersion", id, version: 1 + (version % 3) },
                  { _tag: "Trash", id: outer },
                  { _tag: "Restore", id: outer },
                  { _tag: "Move", id: outer, to: { project } },
                  { _tag: "Archive", id: inside },
                  { _tag: "Unarchive", id: inside },
                  { _tag: "SetFolder", id: kept, keepTogether: version % 3 > 0 },
                  { _tag: "SetFolder", id: inside, keepTogether: version % 3 === 0 },
                  { _tag: "Trash", id: kept, version },
                  { _tag: "Trash", id: kept, version },
                  { _tag: "Restore", id: kept, version },
                  { _tag: "RestoreVersion", id: kept, version },
                ];

          const [latest] = yield* sql`select max(number) as number from library_versions
          where item_id=${id ?? null} and trashed_at is null and not released`;

          const replaced = { id: id ?? "", version: Number(latest?.number ?? 1) };

          const [current] = yield* sql`select max(number) as number from library_versions
          where item_id=${kept} and trashed_at is null`;

          const named = new Set<string>();
          const before = yield* readable;
          const savedBefore = yield* savedVersions;

          const share = (ids: readonly string[]) =>
            Effect.map(textsOf(ids), (texts) => {
              for (const text of [...texts, ...ids.map(() => String(step))]) {
                named.add(text);
              }
            });

          const run = (chosen: readonly [OrganizeStep, ...OrganizeStep[]]) =>
            Effect.gen(function* () {
              yield* share(chosen.map((one) => one.id));
              const { change } = yield* organize(...chosen);
              changes.push({ id: change, before, isUndo: false });
            });

          const undoing = (undone: Change) =>
            Effect.gen(function* () {
              const { change } = yield* undo(undone.id);
              changes.push({ id: change, before, isUndo: true });

              for (const place of [orchard, barn]) {
                for (const text of undone.before[place] ?? []) {
                  named.add(text);
                }
              }
            });

          const next = steppingBack.shift();

          const startSteppingBack = Effect.sync(() => {
            const done = changes.filter(({ isUndo }) => !isUndo);
            steppingBack.push(...done.toReversed().slice(0, 1 + (version % 5)));
          });

          const updating = (text: string) =>
            share([replaced.id]).pipe(
              Effect.andThen(update(text, replaced.id, replaced.version)),
              Effect.andThen(Effect.sync(() => named.add(text))),
            );

          const expiring: Action = expire.pipe(Effect.orDie);

          const erasing: readonly Action[] =
            id === undefined
              ? []
              : [
                  eraseFromLibrary({ item: id, version: null }),
                  eraseFromLibrary({ item: id, version: 1 + (version % 3) }),
                  eraseFromLibrary({ item: kept, version }),
                  eraseFromLibrary({ item: kept, version }),
                ].map((action) => attempt(action));

          const [first, second] = [yield* pick(steps), yield* pick(steps)];

          const keeping: readonly Action[] = [
            ...steps.map((one) => run([one])),
            ...Array.replicate(first && second ? run([first, second]) : Effect.void, 8),
            run([
              {
                _tag: "CreateFolder",
                id: made,
                name: `New ${step}`,
                in: { folder },
                keepTogether: version % 2 === 0,
              },
            ]).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  folders.push(made);
                  loose.push(made);
                }),
              ),
            ),
            ...Array.replicate(
              save({ [`${step}.txt`]: String(step) }, { into: { folder } }).pipe(
                Effect.map((saved) => {
                  named.add(String(step));

                  return files.push(...saved.files.map((file) => file.id));
                }),
              ),
              3,
            ),
            saveItem(
              { [`${step}.txt`]: String(step) },
              { _tag: "Version", item: kept, expectedVersion: Number(current?.number ?? 1) },
            ).pipe(Effect.andThen(Effect.sync(() => named.add(String(step))))),
            ...(id === undefined ? [] : Array.replicate(updating(`Edit ${step}`), 4)),
            ...(past === undefined ? [] : Array.replicate(undoing(past), 10)),
            ...Array.replicate(startSteppingBack, 6),
          ].map((action) => attempt(action));

          const chosen =
            next === undefined
              ? yield* pick([...erasing, ...keeping, expiring, expiring])
              : attempt(undoing(next));

          yield* chosen ?? Effect.void;
          yield* sweep;

          assert.deepEqual(yield* broken, []);
          assert.deepEqual(yield* lostFiles, []);
          const after = yield* readable;

          for (const place of [orchard, barn]) {
            const exposed = [...(after[place] ?? [])].filter(
              (text) => before[place]?.has(text) !== true && !named.has(text),
            );

            assert.deepEqual(exposed, []);
          }

          if (chosen && !erasing.includes(chosen)) {
            const saved = new Set((yield* savedVersions).map((found) => found.id));

            assert.deepEqual(
              savedBefore.filter(
                (found) => !saved.has(found.id) && (chosen !== expiring || !found.binned),
              ),
              [],
            );
          }
        }
      }).pipe(Effect.provide(treeLibrary), Random.withSeed(seed)),
    ),
  );
}
