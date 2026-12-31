import { randomUUID } from "node:crypto";

import { Array, Effect, Random, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
import { readHistory } from "./libraryHistory.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { removeErased } from "./libraryUpkeep.ts";
import { openFromLibrary } from "./openEntry.ts";
import { filesIn, openLibrary } from "./openLibrary.ts";
import { organizeLibrary } from "./organizeLibrary.ts";
import {
  barn,
  limitedTo,
  newFolder,
  orchard,
  organize,
  owner,
  refusalOf,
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

const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })));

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

  const found = yield* sql`with ${openLibrary(sql, reach)}, shown as (
      select s.body,s.path from items i join library_versions v on v.item_id=i.id
        cross join lateral ${filesIn(sql, reach, sql`v.id`)} s
      where not i.in_trash and v.trashed_at is null and not v.released
    )
    select body as text from shown where body is not null
    union select regexp_split_to_table(path,'/') from shown
    union select title from items where not in_trash
    union select description from items where not in_trash and description is not null`.pipe(
    Effect.flatMap(decodeTexts),
  );

  const folders = yield* sql`select id from library_items where project_id=${project}`.pipe(
    Effect.flatMap(decodeIds),
  );

  const histories = yield* Effect.forEach(folders, ({ id }) =>
    readHistory({ id, limit: 1000 }).pipe(limitedTo(project)),
  );

  const told = histories.flatMap(({ changes }) =>
    changes.flatMap(({ note, what }) => [
      note,
      ...what.flatMap((did) => [did.name, ...("from" in did ? [did.from, did.to] : [])]),
    ]),
  );

  return new Set([...found.map(({ text }) => text), ...told.flatMap((name) => name ?? [])]);
});

const update = (name: string, text: string, id: string, version: number) =>
  save({ [name]: text }, { details: { [name]: { replaces: { id, version } } } });

const readable = Effect.all(
  { [orchard]: readableIn(orchard), [barn]: readableIn(barn) },
  { concurrency: "unbounded" },
);

const textsOf = Effect.fnUntraced(function* (ids: readonly string[]) {
  const sql = yield* SqlClient.SqlClient;

  const live = sql`i.trashed_at is null and not i.released`;

  const found = yield* sql`with recursive inside as (
      select i.id from library_items i where i.id=any(${ids}::uuid[]) and ${live}
      union
      select i.id from library_items i join inside f on i.parent_id=f.id where ${live}
    ), own as (select id,item_id from library_versions
      where item_id in (select id from inside) and trashed_at is null and not released),
    listed as (select l.path,l.file_version_id from library_folder_files l
      join own on own.id=l.version_id join library_items i on i.id=l.file_id
      join library_versions v on v.id=l.file_version_id and v.trashed_at is null and not v.released
      where i.left_out_of=own.item_id or ${live}),
    told as (select s.name,s.before,s.after,c.note from library_change_steps s
      join library_changes c on c.id=s.change_id where s.item_id in (select id from inside))
    select body as text from library_versions where body is not null
      and (id in (select id from own) or id in (select file_version_id from listed))
    union select regexp_split_to_table(path,'/') from listed
    union select path from library_versions where path is not null and id in (select id from own)
    union select name from library_items where name is not null and id in (select id from inside)
    union select description from library_items
      where description is not null and id in (select id from inside)
    union select c.note from library_changes c join library_versions v on v.change_id=c.id
      where c.note is not null and v.item_id in (select id from inside)
    union select shown.text from told cross join lateral (values (told.name),(told.note),
      (told.before->>'name'),(told.after->>'name')) shown(text) where shown.text is not null`.pipe(
    Effect.flatMap(decodeTexts),
  );

  return new Set(found.map(({ text }) => text));
});

const decodeHomes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, project: Schema.String })),
);

const homes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`with recursive inside as (
      select id,project_id as project from library_items where project_id is not null
      union
      select i.id,f.project from library_items i join inside f on f.id=coalesce(i.parent_id,
        case when i.trashed_at is not null or i.released then i.last_folder end)
      where i.project_id is null
    ) select id,project from inside`.pipe(Effect.flatMap(decodeHomes));

  return new Map(found.map(({ id, project }) => [id, project]));
});

const involvedIn = Effect.fnUntraced(function* (change: string) {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`select item_id as id from library_change_steps
      where change_id=${change} and item_id is not null
    union select item_id from library_versions where change_id=${change}`.pipe(
    Effect.flatMap(decodeIds),
  );

  return found.map(({ id }) => id);
});

const wordsIn = Effect.fnUntraced(function* (change: string) {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`select after->>'name' as text from library_change_steps
    where change_id=${change} and after->>'name' is not null
    union select note from library_changes where id=${change} and note is not null`.pipe(
    Effect.flatMap(decodeTexts),
  );

  return found.map(({ text }) => text);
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
    select v.id,(v.trashed_at is not null
      or v.item_id in (select id from binned) and not v.released
      or coalesce(l.binned,false)) as binned
    from library_versions v left join listed l on l.id=v.id`.pipe(Effect.flatMap(decodeSaved));
});

const decodeTrashed = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      item: Schema.String,
      version: Schema.NullOr(Schema.Int),
      versionId: Schema.NullOr(Schema.String),
    }),
  ),
);

const trashed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select i.id as item,null::integer as version,null::uuid as "versionId",
        i.created_at
      from library_items i where trashed_at is not null and not is_folder
    union all
    select i.id,v.number,v.id,i.created_at
      from library_versions v join library_items i on i.id=v.item_id
      where v.trashed_at is not null
    order by created_at,version nulls first`.pipe(Effect.flatMap(decodeTrashed));
});
type Trashed = Effect.Success<typeof trashed>[number];

const itemsInTrash = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`select id from library_items where trashed_at is not null`.pipe(
    Effect.flatMap(decodeIds),
  );

  return new Set(found.map(({ id }) => id));
});

const decodeNeeded = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      by: Schema.Literals(["comment", "folder", "save", "trash"]),
      item: Schema.String,
      version: Schema.NullOr(Schema.String),
      save: Schema.NullOr(Schema.String),
    }),
  ),
);

const stillNeeded = Effect.fnUntraced(function* (thrownAway: ReadonlySet<string>) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with recursive binned as (
      select id from library_items where trashed_at is not null or released
      union
      select i.id from library_items i join binned b on i.parent_id=b.id
    )
    select 'save' as by,file_id as item,file_version_id as version,version_id as save
      from library_folder_files where file_version_id is not null
    union all
    (select distinct on (item_id) 'folder',item_id,id,null::uuid from library_versions
      where trashed_at is null and not released and item_id not in (select id from binned)
      order by item_id,number desc)
    union all
    select distinct 'comment',c.item_id,v.id,null::uuid from library_comments c
      left join library_versions v on v.item_id=c.item_id and v.number=c.version
    union all
    select 'trash',i.id,v.id,null from library_items i join library_versions v on v.item_id=i.id
      where not i.released and (v.trashed_at is not null
        or i.trashed_at is not null and not v.released
          and i.id=any(${[...thrownAway]}::uuid[]))`.pipe(Effect.flatMap(decodeNeeded));
});
type Needed = Effect.Success<ReturnType<typeof stillNeeded>>[number];

const keyOf = ({ by, item, version, save: folderSave }: Needed) =>
  [by, item, version, folderSave].join(" ");

const isPartOf = ({ item, version, save: folderSave }: Needed, target: Trashed) =>
  target.versionId === null
    ? item === target.item
    : version === target.versionId || folderSave === target.versionId;

const expire = Effect.fnUntraced(function* (target: Trashed | null) {
  const sql = yield* SqlClient.SqlClient;
  const age = sql`set trashed_at=trashed_at-interval '31 days'`;

  if (!target || target.versionId === null) {
    yield* sql`update library_items ${age} ${target ? sql`where id=${target.item}` : sql``}`;
  }

  if (!target || target.versionId !== null) {
    yield* sql`update library_versions ${age}
      ${target ? sql`where id=${target.versionId}` : sql``}`;
  }

  yield* eraseExpired;
}, Effect.orDie);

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

const decodeListed = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      folder: Schema.String,
      version: Schema.Int,
      file: Schema.String,
      path: Schema.String,
      problem: Schema.NullOr(Schema.String),
    }),
  ),
);

const oldSavesIn = Effect.fnUntraced(function* (project: string, discarded: ReadonlySet<string>) {
  const sql = yield* SqlClient.SqlClient;
  const reach = { owner, projects: [project] } as const;

  return yield* sql`with ${openLibrary(sql, reach)}
    select v.item_id as folder,v.number as version,l.file,l.path,case
        when s.trashed_at is not null or s.released then 'a version in the Trash'
        when o.id=any(${[...discarded]}::uuid[]) then 'a file thrown away'
        when o.trashed_at is null and not o.released and exists (
          with recursive above as (
            select * from library_items where id=o.parent_id
            union all
            select f.* from library_items f join above a on f.id=a.parent_id
          ) select 1 from above where trashed_at is not null) then 'a file in a folder in the Trash'
        when (o.trashed_at is not null or o.released) and o.left_out_of is distinct from v.item_id
          then 'a file another folder left out' end as problem
    from items i join library_versions v on v.item_id=i.id
      cross join lateral ${filesIn(sql, reach, sql`v.id`)} l
      left join library_items o on o.id=l.file left join library_versions s on s.id=l.id
    where i.is_folder and not i.in_trash and i.keep_together and v.trashed_at is null
      and not v.released
    order by v.item_id,v.number,l.position`.pipe(Effect.flatMap(decodeListed));
});

const gainedBy = <A, E, R>(action: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const before = yield* readable;
    yield* action;
    const after = yield* readable;

    return [orchard, barn].map((place) =>
      [...(after[place] ?? [])].filter((text) => before[place]?.has(text) !== true),
    );
  });

const movedFile = Effect.fnUntraced(function* (from: string, to: string) {
  const { files } = yield* save({ "first name.txt": "First" }, { into: { folder: from } });
  const [file] = files;
  assert(file);
  yield* update("second name.txt", "Second", file.id, 1);
  yield* organize({ _tag: "Rename", id: file.id, name: "renamed.txt" });
  yield* organize({ _tag: "Move", id: file.id, to: { folder: to } });

  return file.id;
});

for (const keepTogether of [false, true]) {
  test(
    `bringing back a file's older version, or undoing that, shows nobody anything new after a move ${keepTogether ? "between folders kept together" : "between projects"}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const beds = yield* newFolder("Beds", { in: { project: orchard }, keepTogether });
        const stalls = yield* newFolder("Stalls", { in: { project: barn }, keepTogether });
        const file = yield* movedFile(beds, stalls);
        const nothing = [[], []];
        const shared = (yield* readable)[barn];
        assert.deepEqual(
          ["First", "first name.txt"].filter((text) => shared?.has(text) !== true),
          [],
        );
        let restored = "";

        const restore = Effect.gen(function* () {
          const { change } = yield* organize({ _tag: "RestoreVersion", id: file, version: 1 });
          restored = change;
        });

        const undoRestore = Effect.suspend(() => undo(restored));
        assert.deepEqual(yield* gainedBy(restore), nothing);
        assert.deepEqual(yield* gainedBy(undoRestore), nothing);

        yield* restore;
        yield* organize({ _tag: "Move", id: stalls, to: { project: orchard } });

        if (keepTogether) {
          assert.match(yield* refusalOf(undoRestore), { _tag: "ChangedSince" });
        } else {
          assert.deepEqual(yield* gainedBy(undoRestore), nothing);
        }

        yield* restore;
        const shed = yield* newFolder("Shed", { in: { project: orchard } });
        const away = yield* organize({ _tag: "Move", id: stalls, to: { folder: shed } });
        yield* undo(away.change);
        assert.deepEqual(yield* gainedBy(undoRestore), nothing);

        yield* restore;
        yield* organize({ _tag: "Move", id: file, to: { folder: beds } });
        assert.match(yield* refusalOf(undoRestore), { _tag: "ChangedSince" });
      }).pipe(Effect.provide(treeLibrary)),
    ),
  );
}

const roaming = new Set(["road", "track", "cart", "ferry"]);

for (const seed of ["orchard", "barn", "pond", "reeds", "gate", "lane", ...roaming]) {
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
        const thrownAway = new Set<string>();
        const discarded = new Set<string>();

        for (const [index, folder] of [site, inside, other, beds, stalls].entries()) {
          const name = `start ${index}.txt`;
          const saved = yield* save({ [name]: `Start ${index}` }, { into: { folder } });

          for (const file of saved.files) {
            files.push(file.id);
            yield* update(name, `Second ${index}`, file.id, 1);
          }
        }

        let before = yield* readable;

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

          const [current] = yield* sql`select max(number) as number from library_versions
          where item_id=${kept} and trashed_at is null`;

          const older = 1 + (version % Number(current?.number ?? 1));

          const trashing: readonly OrganizeStep[] =
            id === undefined
              ? []
              : [
                  { _tag: "Trash", id },
                  { _tag: "Trash", id, version: 1 + (version % 3) },
                  { _tag: "Trash", id: kept, version: older },
                  { _tag: "Trash", id: kept, version: older },
                ];

          const travelling: readonly OrganizeStep[] =
            id === undefined
              ? []
              : [
                  { _tag: "Move", id, to: { folder } },
                  { _tag: "Move", id, to: { project } },
                  { _tag: "Move", id: outer, to: { project } },
                  { _tag: "Move", id: kept, to: { project } },
                  { _tag: "Rename", id, name: `r${step}.txt` },
                  { _tag: "RestoreVersion", id, version: 1 + (version % 3) },
                  { _tag: "RestoreVersion", id: kept, version: older },
                  { _tag: "Trash", id },
                  { _tag: "Restore", id },
                  { _tag: "Restore", id, to: { project } },
                  { _tag: "Describe", id, description: `About ${step}` },
                ];

          const everyStep: readonly OrganizeStep[] =
            id === undefined
              ? []
              : [
                  { _tag: "Move", id, to: { folder } },
                  { _tag: "Rename", id, name: `r${step}.txt` },
                  ...trashing,
                  { _tag: "Restore", id },
                  { _tag: "Restore", id, to: { folder } },
                  { _tag: "Unarchive", id, to: { folder } },
                  { _tag: "Describe", id, description: `About ${step}` },
                  { _tag: "Describe", id: outer, description: `Holding ${step}` },
                  { _tag: "Move", id: inside, to: { folder: outer } },
                  { _tag: "Move", id: inside, to: { folder: site } },
                  { _tag: "Pin", id, pinned: version % 2 === 0 },
                  { _tag: "Archive", id },
                  { _tag: "Unarchive", id },
                  { _tag: "Restore", id, version: 1 + (version % 3) },
                  { _tag: "RestoreVersion", id, version: 1 + (version % 3) },
                  { _tag: "Trash", id: outer },
                  { _tag: "Restore", id: outer },
                  { _tag: "Move", id: outer, to: { project } },
                  { _tag: "Archive", id: inside },
                  { _tag: "Unarchive", id: inside },
                  { _tag: "SetFolder", id: kept, keepTogether: version % 3 > 0 },
                  { _tag: "SetFolder", id: inside, keepTogether: version % 3 === 0 },
                  { _tag: "Restore", id: kept, version },
                  { _tag: "RestoreVersion", id: kept, version },
                ];

          const steps = roaming.has(seed) ? travelling : everyStep;

          const [latest] = yield* sql`select max(number) as number from library_versions
          where item_id=${id ?? null} and trashed_at is null and not released`;

          const replaced = { id: id ?? "", version: Number(latest?.number ?? 1) };

          const touched = new Set<string>();
          const undoneItems = new Set<string>();
          const shownThen = new Map<string, ReadonlySet<string>>();
          const homesBefore = yield* homes;
          const readBefore = before;
          const inTrash = yield* itemsInTrash;
          const savedBefore = yield* savedVersions;

          const run = (chosen: readonly [OrganizeStep, ...OrganizeStep[]]) =>
            Effect.gen(function* () {
              const { change } = yield* organizeLibrary({
                change: randomUUID(),
                steps: chosen,
                agreed: true,
                note: `Because ${step}`,
              });

              for (const item of [...chosen.map((one) => one.id), ...(yield* involvedIn(change))]) {
                touched.add(item);
              }

              changes.push({ id: change, before: readBefore, isUndo: false });

              if (chosen.length > 1 && chosen.some(({ _tag }) => _tag === "RestoreVersion")) {
                thrownAway.clear();
                discarded.clear();
              }

              for (const one of chosen) {
                if (one._tag === "Trash" && one.version === undefined) {
                  thrownAway.add(one.id);
                  discarded.add(one.id);
                }
              }
            });

          const undoing = (undone: Change) =>
            Effect.gen(function* () {
              const { change } = yield* undo(undone.id);
              changes.push({ id: change, before: readBefore, isUndo: true });

              for (const place of [orchard, barn]) {
                shownThen.set(
                  place,
                  new Set([...(undone.before[place] ?? []), ...(yield* wordsIn(undone.id))]),
                );
              }

              for (const item of [
                ...(yield* involvedIn(undone.id)),
                ...(yield* involvedIn(change)),
              ]) {
                undoneItems.add(item);
              }

              for (const item of yield* itemsInTrash) {
                if (!inTrash.has(item)) {
                  thrownAway.add(item);
                }
              }
            });

          const next = steppingBack.shift();

          const startSteppingBack = Effect.sync(() => {
            const done = changes.filter(({ isUndo }) => !isUndo);
            steppingBack.push(...done.toReversed().slice(0, 1 + (version % 5)));
          });

          const updating = (text: string) =>
            update(`${step}.txt`, text, replaced.id, replaced.version).pipe(
              Effect.tap(() => Effect.sync(() => touched.add(replaced.id))),
            );

          const target = yield* pick(yield* trashed);
          const expiringAll = attempt(expire(null));
          const expiringOne = target && attempt(expire(target));
          const erasing = target && attempt(eraseFromLibrary(target));

          const [first, second] = [yield* pick(steps), yield* pick(steps)];

          const keeping: readonly Action[] = [
            ...steps.map((one) => run([one])),
            ...trashing.flatMap((one) => Array.replicate(run([one]), 4)),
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
                Effect.tap((saved) =>
                  Effect.sync(() => {
                    for (const file of saved.files) {
                      files.push(file.id);
                      touched.add(file.id);
                    }
                  }),
                ),
              ),
              3,
            ),
            saveItem(
              { [`${step}.txt`]: String(step) },
              { _tag: "Version", item: kept, expectedVersion: Number(current?.number ?? 1) },
            ).pipe(Effect.tap(() => Effect.sync(() => touched.add(kept)))),
            ...(id === undefined ? [] : Array.replicate(updating(`Edit ${step}`), 4)),
            ...(id === undefined
              ? []
              : [
                  sql`insert into library_comments(id,item_id,version,text)
                    select ${randomUUID()},id,${latest?.number ?? null}::integer,'Water this'
                    from library_items where id=${id}`,
                ]),
            ...(past === undefined ? [] : Array.replicate(undoing(past), 10)),
            ...Array.replicate(startSteppingBack, 6),
          ].map((action) => attempt(action));

          const deleting = [erasing, expiringOne].filter((action) => action !== undefined);

          const chosen =
            next === undefined
              ? yield* pick([
                  ...deleting.flatMap((action) => Array.replicate(action, 15)),
                  ...keeping,
                  expiringAll,
                ])
              : attempt(undoing(next));

          for (const thrown of thrownAway) {
            if (!inTrash.has(thrown)) {
              thrownAway.delete(thrown);
            }
          }

          const neededBefore = yield* stillNeeded(thrownAway);
          yield* chosen ?? Effect.void;

          if (step % 4 === 0) {
            yield* sweep;
          }

          assert.deepEqual(yield* broken, []);
          assert.deepEqual(yield* lostFiles, []);
          before = yield* readable;

          const live = yield* sql`select id from library_items
            where trashed_at is null and not released`.pipe(Effect.flatMap(decodeIds));

          for (const { id: item } of live) {
            discarded.delete(item);
          }

          for (const place of [orchard, barn]) {
            const listed = yield* oldSavesIn(place, discarded);
            assert.deepEqual(
              listed.filter(({ problem }) => problem !== null),
              [],
            );
            const one = yield* pick(listed);

            if (one) {
              const { shown } = yield* openFromLibrary({
                id: one.folder,
                version: one.version,
              }).pipe(limitedTo(place));

              assert.deepEqual(
                shown?.files.map(({ path }) => path),
                listed
                  .filter(
                    ({ folder: top, version: number }) =>
                      top === one.folder && number === one.version,
                  )
                  .map(({ path }) => path),
              );
            }
          }

          const homesNow = yield* homes;

          for (const place of [orchard, barn]) {
            const shared = yield* textsOf(
              [...touched].filter((item) => homesNow.get(item) === place),
            );

            const returned = yield* textsOf(
              [...undoneItems].filter(
                (item) => (homesBefore.get(item) ?? homesNow.get(item)) === place,
              ),
            );

            const exposed = [...(before[place] ?? [])].filter(
              (text) =>
                readBefore[place]?.has(text) !== true &&
                !shared.has(text) &&
                !(returned.has(text) && shownThen.get(place)?.has(text)),
            );

            assert.deepEqual(exposed, []);
          }

          const saved = new Set((yield* savedVersions).map((found) => found.id));

          const isDeleting = [...deleting, expiringAll].some((action) => action === chosen);

          if (isDeleting) {
            const remaining = new Set((yield* stillNeeded(thrownAway)).map(keyOf));

            const expired = new Set(
              savedBefore.flatMap(({ id: old, binned }) => (binned ? old : [])),
            );

            const stillWanted = (needed: Needed) =>
              chosen === expiringAll
                ? needed.by === "save" ||
                  (needed.by === "folder" && !expired.has(needed.version ?? ""))
                : !target ||
                  !isPartOf(needed, target) ||
                  (chosen === expiringOne && needed.by === "save");

            assert.deepEqual(
              neededBefore.filter(
                (needed) =>
                  !remaining.has(keyOf(needed)) &&
                  stillWanted(needed) &&
                  (needed.save === null || saved.has(needed.save)),
              ),
              [],
            );
          }

          if (chosen !== erasing) {
            assert.deepEqual(
              savedBefore.filter((found) => !saved.has(found.id) && !(isDeleting && found.binned)),
              [],
            );
          }
        }
      }).pipe(Effect.provide(treeLibrary), Random.withSeed(seed)),
    ),
  );
}
