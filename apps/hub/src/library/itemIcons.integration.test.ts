import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SavedIcon } from "@fleetfrog/protocol/domain/savedIcon";
import { pictureInIcon } from "@fleetfrog/protocol/library/libraryIcon";
import { libraryIconsPath } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { bearer, connect, reply } from "../client/testMcpClient.ts";
import { readFolder } from "./browseLibrary.ts";
import { eraseExpired, eraseFromLibrary } from "./eraseItems.ts";
import { readHistory } from "./libraryHistory.ts";
import { readTrash } from "./readTrash.ts";
import { librarySetup } from "./testLibrary.ts";
import {
  asAgent,
  newFolder,
  orchard,
  organize,
  owner,
  refusalOf,
  save,
  treeLibrary,
  undo,
} from "./testTree.ts";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAg==";
const otherPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAw==";
const byName = { by: "name", descending: false } as const;

const iconsIn = (folder: string) =>
  readFolder({ in: { folder }, sort: byName }).pipe(
    Effect.map(({ entries }) => entries.map(({ name, icon }) => [name, icon])),
  );

test(
  "an icon stays with its item through new versions and moves, and undo brings back the last one",
  liveEffect(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans");
      const old = yield* newFolder("Old");

      const {
        files: [file],
      } = yield* save({ "bed.md": "A" }, { into: { folder: plans } });

      assert(file);
      const { id } = file;
      yield* organize({ _tag: "SetIcon", id, icon: "leaf" });
      const second = yield* organize({ _tag: "SetIcon", id, icon: png });

      yield* save(
        { "bed.md": "B" },
        { into: { folder: plans }, details: { "bed.md": { replaces: { id, version: 1 } } } },
      );
      yield* organize({ _tag: "Move", id, to: { folder: old } });

      const [[, picture] = []] = yield* iconsIn(old);
      assert(picture && pictureInIcon(picture));
      assert.match((yield* readHistory({ id })).changes.at(-2)?.what, [
        { did: "changed settings", setting: "icon" },
      ]);

      assert.match(yield* refusalOf(undo(second.change)), { _tag: "ChangedSince" });
      const cleared = yield* organize({ _tag: "SetIcon", id, icon: null });
      assert.deepEqual(yield* iconsIn(old), [["bed.md", undefined]]);
      yield* undo(cleared.change);
      assert.deepEqual(yield* iconsIn(old), [["bed.md", picture]]);

      yield* organize({ _tag: "Trash", id });
      assert.match(yield* readTrash(), [{ item: id, icon: picture }]);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "items with the same picture share one copy",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const plans = yield* newFolder("Plans");
      const old = yield* newFolder("Old");

      const count = sql`select 1 from library_icons where owner=${owner}`.pipe(
        Effect.map((rows) => rows.length),
      );

      yield* organize({ _tag: "SetIcon", id: plans, icon: png }).pipe(asAgent);
      yield* organize({ _tag: "SetIcon", id: old, icon: png });
      assert.equal(yield* count, 1);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "deleting an item for good removes its picture once no other item or undo needs it",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const plans = yield* newFolder("Plans");
      const old = yield* newFolder("Old");
      const count = Effect.map(sql`select 1 from library_icons`, (rows) => rows.length);

      yield* organize({ _tag: "SetIcon", id: plans, icon: png });
      yield* organize({ _tag: "SetIcon", id: old, icon: png });
      const cleared = yield* organize({ _tag: "SetIcon", id: old, icon: null });

      yield* organize({ _tag: "Trash", id: plans });
      yield* eraseFromLibrary({ item: plans, version: null });
      assert.equal(yield* count, 1);
      yield* undo(cleared.change);

      yield* organize({ _tag: "Trash", id: old });
      yield* eraseFromLibrary({ item: old, version: null });
      assert.equal(yield* count, 0);
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "an archived file keeps its picture when its folder is deleted for good or expires",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const pictured = (id: string) =>
        sql`select 1 from library_items i join library_icons p
          on i.icon='image:'||p.sha256 where i.id=${id}`.pipe(Effect.map((rows) => rows.length));

      const gone = [
        (item: string) => eraseFromLibrary({ item, version: null }),
        () =>
          sql`update library_items set trashed_at=trashed_at-interval '31 days'`.pipe(
            Effect.andThen(eraseExpired),
          ),
      ];

      for (const [index, leave] of gone.entries()) {
        const plans = yield* newFolder(`Plans ${index}`);

        const {
          files: [file],
        } = yield* save({ [`bed ${index}.md`]: "A" }, { into: { folder: plans } });

        assert(file);
        yield* organize(
          { _tag: "SetIcon", id: file.id, icon: png },
          { _tag: "SetIcon", id: plans, icon: otherPng },
        );
        yield* organize({ _tag: "Archive", id: file.id });
        yield* organize({ _tag: "Trash", id: plans });
        yield* leave(plans);

        assert.equal(yield* pictured(file.id), 1);
        assert.equal((yield* sql`select 1 from library_icons`).length, 1);
      }
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "redoing a folder's creation still finds its picture after something else is deleted for good",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const plans = randomUUID();
      const old = yield* newFolder("Old");

      const made = yield* organize(
        { _tag: "CreateFolder", id: plans, name: "Plans", in: null },
        { _tag: "SetIcon", id: plans, icon: png },
      );

      const undone = yield* undo(made.change);
      yield* organize({ _tag: "Trash", id: old });
      yield* eraseFromLibrary({ item: old, version: null });
      yield* undo(undone.change);

      assert.equal(
        (yield* sql`select 1 from library_items i join library_icons p
          on i.icon='image:'||p.sha256 where i.id=${plans}`).length,
        1,
      );
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "a project's folder keeps the project's icon, and unknown or oversized icons are refused",
  liveEffect(() =>
    Effect.gen(function* () {
      const plans = yield* newFolder("Plans", { in: { project: orchard } });
      const { folder } = yield* readFolder({ in: { project: orchard }, sort: byName });
      assert(folder);

      assert.match(yield* refusalOf(organize({ _tag: "SetIcon", id: folder.id, icon: "leaf" })), {
        _tag: "ProjectFolder",
      });
      assert.match(
        yield* refusalOf(organize({ _tag: "SetIcon", id: plans, icon: "logo:no-such-logo" })),
        { _tag: "UnknownIcon" },
      );

      const accepts = Schema.is(SavedIcon);
      assert.deepEqual(
        ["data:image/svg+xml;base64,AAAA", png + "A".repeat(32768), "image:abc", png].map(accepts),
        [false, false, false, true],
      );
    }).pipe(Effect.provide(treeLibrary)),
  ),
);

test(
  "agents set icons with library-organize, and only the owner can load the picture",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, grant, owner: cookie, request, signIn } = yield* librarySetup;
      const id = randomUUID();
      yield* dashboard("OrganizeLibrary", {
        change: randomUUID(),
        steps: [{ _tag: "CreateFolder", id, name: "Plans", in: null }],
      });

      const { call } = yield* connect(editor.env);

      const set = (icon: string | null) =>
        call("library-organize", { change: randomUUID(), steps: [{ action: "icon", id, icon }] });

      yield* set(png);

      const { entry } = yield* dashboard("OpenFromLibrary", { id });
      assert.match(reply(yield* call("library-show", { id })), { icon: entry.icon });
      const address = `${libraryIconsPath}/${pictureInIcon(entry.icon ?? "")}`;
      const open = (headers: Record<string, string>) => request(address, { headers });
      const shown = yield* open({ cookie });
      assert.equal(shown.status, 200);
      assert.equal(shown.headers.get("content-type"), "image/png");
      assert.equal(shown.headers.get("x-content-type-options"), "nosniff");
      assert.equal((yield* open({})).status, 401);

      const other = yield* signIn("other");
      assert.equal((yield* open({ cookie: other })).status, 404);

      const reader = yield* grant(cookie, "read", "all");

      assert.equal((yield* open(bearer(reader.env.FLEETFROG_TOKEN))).status, 404);
      assert.equal(shown.headers.get("cache-control"), "private, no-cache, no-transform");
      const known = { cookie, "if-none-match": shown.headers.get("etag") ?? "" };
      assert.equal((yield* open(known)).status, 304);

      const refused = yield* reader
        .client("OrganizeLibrary", {
          change: randomUUID(),
          steps: [{ _tag: "SetIcon", id, icon: null }],
        })
        .pipe(Effect.flip);

      assert(refused);
      yield* set(null);
      assert.equal((yield* dashboard("OpenFromLibrary", { id })).entry.icon, undefined);
    }),
  ),
);
