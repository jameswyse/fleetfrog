import { createHash, randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { libraryTree } from "./0174_libraryTree.ts";
import { migrations } from "./migrations.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const orchard = randomUUID();
const grant = randomUUID();

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const day = (number: number) => `2026-09-${String(number).padStart(2, "0")}T10:00:00.123456Z`;

interface OldVersion {
  readonly files: Readonly<Record<string, string>>;
  readonly kind?: string;
  readonly lead?: number;
  readonly trashedAt?: string;
  readonly missing?: readonly string[];
}

interface OldItem {
  readonly title: string;
  readonly project?: string;
  readonly folder?: string;
  readonly pinned?: boolean;
  readonly lastVersion?: number;
  readonly trashedAt?: string;
  readonly savedOn: number;
  readonly versions: ReadonlyArray<OldVersion | null>;
}

const seedItem = Effect.fnUntraced(function* (item: OldItem) {
  const sql = yield* SqlClient.SqlClient;
  const id = randomUUID();
  const { title, project = null, folder = null, pinned = false, savedOn, versions } = item;

  yield* sql`insert into library_items ${sql.insert({
    id,
    owner,
    title,
    project_id: project,
    folder,
    pinned,
    last_version: item.lastVersion ?? versions.length,
    trashed_at: item.trashedAt ?? null,
    created_at: day(1),
  })}`;

  const saves: string[] = [];

  for (const [index, version] of versions.entries()) {
    const save = randomUUID();
    saves.push(save);

    if (version === null) {
      continue;
    }

    yield* sql`insert into library_versions ${sql.insert({
      save_id: save,
      item_id: id,
      number: index + 1,
      expected: index,
      request: `request ${save}`,
      new_title: index === 0 ? title : null,
      kind: version.kind ?? "document",
      lead: version.lead ?? 0,
      saved_by: grant,
      reported_origin: JSON.stringify({ app: "Shed CLI", machine: null }),
      started_at: day(savedOn),
      saved_at: day(savedOn + index),
      trashed_at: version.trashedAt ?? null,
    })}`;

    for (const [position, [path, body]] of Object.entries(version.files).entries()) {
      yield* sql`insert into library_files ${sql.insert({
        save_id: save,
        position,
        path,
        size: Buffer.byteLength(body),
        sha256: sha256(body),
        received: true,
        body,
        missing: version.missing?.includes(path) ?? false,
      })}`;
    }
  }

  return { id, saves };
});

const seedOwner = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
  yield* sql`insert into projects(owner,project_id,saved) values (${owner},${orchard},'{}')`;
});

const upgraded = <A, E, E2>(
  seed: Effect.Effect<A, E, SqlClient.SqlClient>,
  check: (seeded: A) => Effect.Effect<void, E2, SqlClient.SqlClient>,
) =>
  Effect.suspend(() => {
    let seeded: { readonly value: A } | null = null;

    const before = seedOwner.pipe(
      Effect.andThen(seed),
      Effect.tap((value) =>
        Effect.sync(() => {
          seeded = { value };
        }),
      ),
      Effect.asVoid,
    );

    return Effect.gen(function* () {
      assert(seeded);
      yield* check(seeded.value);
    }).pipe(
      Effect.provide(
        upgradedTestDatabase("0174_libraryTree", before, {
          ...migrations,
          "0174_libraryTree": libraryTree,
        }),
      ),
    );
  });

const readTree = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const rows = yield* sql`with recursive tree as (
      select id,coalesce(name,'Project') as path from library_items where parent_id is null
        and is_folder
      union all
      select i.id,t.path||'/'||i.name from library_items i join tree t on i.parent_id=t.id
    )
    select t.path,i.is_folder as folder,i.keep_together as together,
      i.archived_at is not null as archived,i.trashed_at is not null as trashed
    from tree t join library_items i using(id)`;

  return rows
    .map(({ path, folder, together, archived, trashed }) =>
      [
        `${String(path)}${folder === true ? "/" : ""}`,
        ...(together === true ? ["together"] : []),
        ...(archived === true ? ["archived"] : []),
        ...(trashed === true ? ["trashed"] : []),
      ].join(" "),
    )
    .toSorted();
});

test(
  "one-file items become files, and items with several files become folders kept together",
  liveEffect(() =>
    upgraded(
      Effect.gen(function* () {
        const plain = { project: orchard, savedOn: 2, versions: [{ files: { "a.md": "a" } }] };
        yield* seedItem({ ...plain, title: "Pruning plan", folder: "Notes" });
        yield* seedItem({
          ...plain,
          title: "Old plan",
          savedOn: 1,
          folder: "notes",
          trashedAt: day(9),
        });
        yield* seedItem({ ...plain, title: "Row 3/4", folder: "In/out", pinned: true });
        yield* seedItem({ ...plain, title: "Shed: map?.MD" });
        yield* seedItem({ title: "Loose", savedOn: 2, versions: [{ files: { "x/b.txt": "b" } }] });
        yield* seedItem({
          ...plain,
          title: "Field/guide",
          versions: [
            { files: { "index.html": "one", "Assets/a.css": "a", "assets/b.css": "b" } },
            { files: { "index.html": "two" }, kind: "website" },
          ],
        });
        yield* seedItem({
          ...plain,
          title: "Once had two",
          versions: [{ files: { "a.md": "a", "b.md": "b" } }, { files: { "a.md": "a" } }],
        });
      }),
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;

          assert.deepEqual(yield* readTree, [
            "Project/",
            "Project/Field-guide/ together",
            "Project/Field-guide/index.html",
            "Project/In-out/",
            "Project/In-out/Row 3-4.md",
            "Project/Notes/",
            "Project/Notes/Old plan.md trashed",
            "Project/Notes/Pruning plan.md",
            "Project/Once had two/ together",
            "Project/Once had two/a.md",
            "Project/Shed: map?.MD",
            "Unsorted/",
            "Unsorted/Loose.txt",
          ]);
          assert.deepEqual(yield* sql`select name from library_items where pinned`, [
            { name: "Row 3-4.md" },
          ]);
          assert.deepEqual(
            yield* sql`select name from library_items where id in
              (select opens_to from library_items where name='Field-guide')`,
            [{ name: "index.html" }],
          );
          assert.deepEqual(
            yield* sql`select path from library_versions v join library_items i on i.id=v.item_id
              where i.name='Loose.txt'`,
            [{ path: "x/b.txt" }],
          );
        }),
    ),
  ),
);

test(
  "items that would share a name are told apart, and hidden ones keep theirs",
  liveEffect(() =>
    upgraded(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const file = { project: orchard, versions: [{ files: { "a.md": "a" } }] };
        const long = "計".repeat(240);
        yield* seedItem({ ...file, title: "Backlog", savedOn: 2 });
        yield* seedItem({ ...file, title: "backlog.md", savedOn: 4 });
        yield* seedItem({ ...file, title: "BACKLOG", savedOn: 3 });
        yield* seedItem({ ...file, title: "Backlog", savedOn: 5, trashedAt: day(9) });
        const { id } = yield* seedItem({ ...file, title: "Backlog", savedOn: 6 });
        yield* sql`insert into library_archives(item_id) values (${id})`;
        yield* seedItem({ ...file, title: "In a folder", folder: "Notes", savedOn: 2 });
        yield* seedItem({
          project: orchard,
          title: "notes",
          savedOn: 8,
          versions: [{ files: { "a.md": "a", "b.md": "b" } }],
        });
        yield* seedItem({ ...file, title: long, folder: "Long", savedOn: 3 });
        yield* seedItem({ ...file, title: long, folder: "Long", savedOn: 2 });
        yield* seedItem({ ...file, title: "Cafe\u0301", folder: "Accents", savedOn: 3 });
        yield* seedItem({ ...file, title: "CAF\u00c9", folder: "Accents", savedOn: 2 });
      }),
      () =>
        Effect.gen(function* () {
          const long = "計".repeat(240);

          assert.deepEqual(yield* readTree, [
            "Project/",
            "Project/Accents/",
            "Project/Accents/CAF\u00c9 2.md",
            "Project/Accents/Cafe\u0301.md",
            "Project/BACKLOG 2.md",
            "Project/Backlog 3.md",
            "Project/Backlog.md archived",
            "Project/Backlog.md trashed",
            "Project/Long/",
            `Project/Long/${long} 2.md`,
            `Project/Long/${long}.md`,
            "Project/Notes/",
            "Project/Notes/In a folder.md",
            "Project/backlog.md",
            "Project/notes 2/ together",
            "Project/notes 2/a.md",
            "Project/notes 2/b.md",
          ]);
        }),
    ),
  ),
);

test(
  "every save of a folder keeps its exact files, order, main file and stored copies",
  liveEffect(() =>
    upgraded(
      seedItem({
        title: "Field guide",
        project: orchard,
        savedOn: 2,
        lastVersion: 7,
        versions: [
          { files: { "z.html": "home", "Assets/a.css": "a", "assets/b.css": "b" }, lead: 0 },
          { files: { "z.html": "home 2", "Assets/a.css": "a" }, trashedAt: day(8) },
          null,
          { files: { "assets/A.css": "a", "z.html": "home" }, kind: "website", lead: 1 },
        ],
      }),
      ({ id, saves }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;

          const lists = yield* sql`select l.version_id as save,l.position,l.path,v.number,
              v.released,i.name
            from library_folder_files l join library_versions v on v.id=l.file_version_id
              join library_items i on i.id=l.file_id and i.id=v.item_id
            order by array_position(${saves}::uuid[],l.version_id),l.position`;

          const [first, second, , last] = saves;

          assert.deepEqual(lists, [
            {
              save: first,
              position: 0,
              path: "z.html",
              number: 1,
              released: false,
              name: "z.html",
            },
            {
              save: first,
              position: 1,
              path: "Assets/a.css",
              number: 1,
              released: false,
              name: "A.css",
            },
            {
              save: first,
              position: 2,
              path: "assets/b.css",
              number: 1,
              released: false,
              name: "b.css",
            },
            {
              save: second,
              position: 0,
              path: "z.html",
              number: 2,
              released: true,
              name: "z.html",
            },
            {
              save: second,
              position: 1,
              path: "Assets/a.css",
              number: 1,
              released: false,
              name: "A.css",
            },
            {
              save: last,
              position: 0,
              path: "assets/A.css",
              number: 1,
              released: false,
              name: "A.css",
            },
            { save: last, position: 1, path: "z.html", number: 3, released: false, name: "z.html" },
          ]);

          assert.deepEqual(
            yield* sql`select id,number,kind,lead,trashed_at is not null as trashed
              from library_versions where item_id=${id} order by number`,
            [
              { id: first, number: 1, kind: "document", lead: 0, trashed: false },
              { id: second, number: 2, kind: "document", lead: 0, trashed: true },
              { id: last, number: 4, kind: "website", lead: 1, trashed: false },
            ],
          );
          assert.deepEqual(yield* sql`select last_version from library_items where id=${id}`, [
            { last_version: 7 },
          ]);
          assert.deepEqual(
            yield* sql`select count(*)::integer as copies,max(s.item_id::text) as item
              from library_stored_files s join library_versions v on v.id=s.version_id
              where v.sha256=${sha256("a")}`,
            [{ copies: 3, item: id }],
          );
          assert.deepEqual(yield* sql`select name,parent_id from library_items where released`, [
            { name: "b.css", parent_id: null },
          ]);
        }),
    ),
  ),
);

test(
  "a file is marked as left out only when a later save that's still there dropped it",
  liveEffect(() =>
    upgraded(
      seedItem({
        title: "Field guide",
        project: orchard,
        savedOn: 2,
        versions: [
          { files: { "a.md": "a", "dropped.md": "b", "returned.md": "c" } },
          { files: { "a.md": "a", "thrown.md": "d" }, trashedAt: day(8) },
          { files: { "a.md": "a" } },
          { files: { "a.md": "a", "returned.md": "c" } },
          { files: { "a.md": "a", "later.md": "e", "dropped.md": "b" }, trashedAt: day(8) },
        ],
      }),
      ({ id }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;

          assert.deepEqual(
            yield* sql`select name,released,left_out_of from library_items
              where not is_folder order by name`,
            [
              { name: "a.md", released: false, left_out_of: null },
              { name: "dropped.md", released: true, left_out_of: id },
              { name: "later.md", released: true, left_out_of: null },
              { name: "returned.md", released: false, left_out_of: null },
              { name: "thrown.md", released: true, left_out_of: null },
            ],
          );
        }),
    ),
  ),
);

test(
  "versions, archives, saved page values, previews, receipts and waiting work all survive",
  liveEffect(() =>
    upgraded(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const file = { project: orchard, savedOn: 2 };

        const kept = yield* seedItem({
          ...file,
          title: "Checklist",
          lastVersion: 5,
          versions: [
            { files: { "a.html": "one" }, missing: ["a.html"] },
            { files: { "a.html": "one" }, trashedAt: "2026-09-08T10:00:00.123456Z" },
          ],
        });

        const older = yield* seedItem({
          ...file,
          title: "Older",
          versions: [kept].map(() => ({
            files: { "a.md": "old" },
          })),
        });

        const oldest = yield* seedItem({
          ...file,
          title: "Oldest",
          versions: [{ files: { "a.md": "oldest" } }],
        });

        yield* sql`update library_items set page_storage='[["row","3"]]',page_storage_revision=4
          where id=${kept.id}`;
        yield* sql`insert into library_previews(save_id,media_type,data)
          values (${kept.saves[0]},'image/png','\\x01')`;

        const archive = randomUUID();
        yield* sql`insert into library_archives
          (item_id,id,archived_at,archived_by,reason,replaced_by,writer_searched,reported_origin)
          values (${older.id},${archive},${day(3)},${grant},'Out of date',${kept.id},true,'{"app":"Shed","machine":null}'),
            (${oldest.id},gen_random_uuid(),${day(3)},null,null,${older.id},false,null)`;

        const uploads = [
          { save: randomUUID(), item: randomUUID(), last: 0, expected: 0, title: "New lid" },
          { save: randomUUID(), item: kept.id, last: 5, expected: 1, title: null },
        ];

        for (const { save, item, last, expected, title } of uploads) {
          if (last === 0) {
            yield* sql`insert into library_items(id,owner,project_id,title,folder)
              values (${item},${owner},${orchard},'New lid','Parts')`;
          }

          yield* sql`insert into library_versions
              (save_id,item_id,expected,request,new_title,kind,saved_by,token_hash,expires_at)
            values (${save},${item},${expected},${`request ${save}`},${title},null,${grant},${save},
              now()+interval '1 hour')`;
          yield* sql`insert into library_files(save_id,position,path,size,sha256,received,body)
            values (${save},0,'a.md',1,'aa',true,'a'),(${save},1,'b.md',1,null,false,null)`;
        }

        const removal = { folder: randomUUID(), item_id: randomUUID() };
        yield* sql`insert into library_removals ${sql.insert(removal)}`;
        const folders = yield* sql`select save_id as save,folder from library_versions`;

        return { kept, older, oldest, archive, uploads, removal, folders };
      }),
      ({ kept, older, oldest, archive, uploads, removal, folders }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;

          assert.deepEqual(
            yield* sql`select is_folder,last_version,page_storage,page_storage_revision::integer
              as revision from library_items where id=${kept.id}`,
            [
              {
                is_folder: true,
                last_version: 5,
                page_storage: '[["row","3"]]',
                revision: 4,
              },
            ],
          );
          assert.deepEqual(
            yield* sql`select number,to_char(trashed_at at time zone 'UTC','DD HH24:MI:SS.US') as at
              from library_versions where item_id=${kept.id} order by number`,
            [
              { number: 1, at: null },
              { number: 2, at: "08 10:00:00.123456" },
            ],
          );
          assert.deepEqual(yield* sql`select version_id from library_previews`, [
            { version_id: kept.saves[0] },
          ]);
          assert.deepEqual(
            yield* sql`select a.item_id,a.reason,a.replaced_by,a.writer_searched,
                i.archived_at=${day(3)}::timestamptz as dated,a.id=${archive} as first
              from library_archives a join library_items i on i.id=a.item_id order by reason`,
            [
              {
                item_id: older.id,
                reason: "Out of date",
                replaced_by: kept.id,
                writer_searched: true,
                dated: true,
                first: true,
              },
              {
                item_id: oldest.id,
                reason: null,
                replaced_by: older.id,
                writer_searched: false,
                dated: true,
                first: false,
              },
            ],
          );
          assert.deepEqual(
            yield* sql`select id,required_pattern is null as titled,text from client_saves
              where id=any(${[...kept.saves, archive]}::uuid[]) order by titled desc,text`,
            [
              { id: kept.saves[0], titled: true, text: "Checklist" },
              ...[archive, kept.saves[1]]
                .map((id) => ({ id, titled: false, text: id === archive ? older.id : kept.id }))
                .toSorted((a, b) => (a.text < b.text ? -1 : 1)),
            ],
          );
          assert.deepEqual(
            yield* sql`select item_id,request,saved_by from library_changes
              where id=${kept.saves[1]}`,
            [{ item_id: kept.id, request: `request ${kept.saves[1]}`, saved_by: grant }],
          );
          assert.deepEqual(
            yield* sql`select id,item_id,plan,token_hash,
                (select json_agg(json_build_array(path,received) order by position)
                  from library_upload_files where upload_id=id) as files
              from library_uploads order by array_position(${uploads.map(({ save }) => save)}::uuid[],id)`,
            [
              {
                id: uploads[0]?.save,
                item_id: uploads[0]?.item,
                plan: {
                  _tag: "Item",
                  to: { _tag: "New", title: "New lid", project: orchard, folder: "Parts" },
                },
                token_hash: uploads[0]?.save,
                files: [
                  ["a.md", true],
                  ["b.md", false],
                ],
              },
              {
                id: uploads[1]?.save,
                item_id: kept.id,
                plan: {
                  _tag: "Item",
                  to: { _tag: "Version", item: kept.id, expectedVersion: 1 },
                },
                token_hash: uploads[1]?.save,
                files: [
                  ["a.md", true],
                  ["b.md", false],
                ],
              },
            ],
          );
          assert.deepEqual(yield* sql`select item_id,folder,path from library_removals`, [
            { ...removal, path: null },
          ]);

          const folderOf = new Map(folders.map(({ save, folder }) => [save, folder]));

          yield* sql`delete from library_uploads where id=${uploads[0]?.save ?? null}`;
          yield* sql`delete from library_items where id=${oldest.id}`;

          assert.deepEqual(
            yield* sql`select item_id,folder,path from library_removals order by id offset 1`,
            [
              {
                item_id: uploads[0]?.item,
                folder: folderOf.get(uploads[0]?.save),
                path: null,
              },
              { item_id: oldest.id, folder: folderOf.get(oldest.saves[0]), path: "a.md" },
            ],
          );
        }),
    ),
  ),
);

test(
  "a person with a full Library can still be removed",
  liveEffect(() =>
    upgraded(
      seedItem({
        title: "Field guide",
        project: orchard,
        folder: "Guides",
        savedOn: 2,
        versions: [
          { files: { "index.html": "one", "a.css": "a" }, kind: "website" },
          { files: { "index.html": "two" }, kind: "website" },
        ],
      }),
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`delete from users where id=${owner}`;

          assert.deepEqual(
            yield* sql`select (select count(*) from library_items)::integer as items,
              (select count(*) from library_changes)::integer as changes,
              (select count(*) from library_removals)::integer as removals`,
            [{ items: 0, changes: 0, removals: 3 }],
          );
        }),
    ),
  ),
);
