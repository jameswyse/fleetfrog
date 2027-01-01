import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import {
  MobileLibraryChangedV1,
  MobileLibraryCommentsV1,
  MobileLibraryItemV1,
  MobileLibraryPageV1,
  MobileLibraryVersionsV1,
} from "@fleetfrog/protocol/dashboard/mobileLibraryV1";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { commentOnLibrary } from "../library/libraryComments.ts";
import { readHistory } from "../library/libraryHistory.ts";
import {
  asAgent,
  barn,
  newFolder,
  orchard,
  organize,
  owner,
  readTree,
  save,
} from "../library/testTree.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { disconnectDevice } from "./connectedDevices.ts";
import {
  assertUnavailable,
  device,
  itemDetails,
  library,
  postJson,
  readJson,
  run,
  setup,
} from "./testMobileLibrary.ts";

const changed = readJson(MobileLibraryChangedV1);
const comments = readJson(MobileLibraryCommentsV1);
const versions = readJson(MobileLibraryVersionsV1);
const item = readJson(MobileLibraryItemV1);
const folders = readJson(MobileLibraryPageV1);

const readRefusal = Effect.fnUntraced(function* (response: Response, status: number = 409) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("fleetfrog-sign-in"), null);

  return yield* Effect.promise(() => response.json());
});

const phone = Effect.gen(function* () {
  const { request, signedIn: reader } = yield* setup;
  const signedIn = yield* device(owner, "mobile-organize");

  const send = (path: string, body: unknown, secret = signedIn.secret) =>
    request(library + path, postJson(body), secret);

  const change = (
    steps: readonly unknown[],
    options: Readonly<Record<string, string | number | boolean | readonly string[]>> = {},
  ) => send("/changes", { change: randomUUID(), steps, ...options });

  const undo = (id: string) => send("/changes/undo", { change: randomUUID(), undo: id });

  return { request, reader, signedIn, send, change, undo };
});

const savedFile = Effect.fnUntraced(function* (folder: string, name: string = "pump.md") {
  const {
    files: [file],
  } = yield* save({ [name]: "One" }, { into: { folder } });

  assert(file);

  return file.id;
});

const orchardFolder = (name: string) => newFolder(name, { in: { project: orchard } });

const countRows = Effect.fnUntraced(function* (table: "library_changes" | "library_comments") {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`select count(*)::int as rows from ${sql(table)}`;

  return Number(row?.rows);
});

const parentOf = Effect.fnUntraced(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`select parent_id as parent from library_items where id=${id}`;

  return String(row?.parent);
});

const shareWith = Effect.fnUntraced(function* (project: string, label: string) {
  const sql = yield* SqlClient.SqlClient;
  const id = randomUUID();
  yield* sql`insert into project_grants(owner,id,access,label,project_ids)
    values (${owner},${id},'read',${label},${[project]}::text[])`;

  return id;
});

test(
  "a phone can pin, rename, move, describe, archive and delete an item, and undo each edit",
  run(() =>
    Effect.gen(function* () {
      const { request, signedIn, change, undo } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const parts = yield* orchardFolder("Parts");
      const id = yield* savedFile(manuals);
      const read = request(itemDetails(id), undefined, signedIn.secret);
      const before = (yield* item(yield* read)).entry;

      for (const [step, expected] of [
        [{ _tag: "Pin", pinned: true }, { pinned: true }],
        [{ _tag: "Rename", name: "Water pump.md", was: "pump.md" }, { name: "Water pump.md" }],
        [
          { _tag: "Describe", description: "For the pond", was: null },
          { description: "For the pond" },
        ],
        [{ _tag: "Move", to: { folder: parts }, was: manuals }, { parent: parts }],
      ] as const) {
        const edit = yield* changed(yield* change([{ ...step, id }]));
        assert.match((yield* item(yield* read)).entry, expected);
        yield* changed(yield* undo(edit.change));
        assert.deepEqual((yield* item(yield* read)).entry, before);
      }

      const archived = yield* changed(yield* change([{ _tag: "Archive", id, reason: "Replaced" }]));
      assert.match((yield* item(yield* read)).entry.archived, { reason: "Replaced" });
      yield* changed(yield* undo(archived.change));
      yield* changed(yield* change([{ _tag: "Archive", id }]));
      yield* changed(yield* change([{ _tag: "Unarchive", id }]));
      assert.equal((yield* item(yield* read)).entry.archived, undefined);

      const trashed = yield* changed(yield* change([{ _tag: "Trash", id }]));
      yield* assertUnavailable(yield* read);
      yield* changed(yield* undo(trashed.change));
      assert.deepEqual((yield* item(yield* read)).entry, before);

      const history = yield* readHistory({ id });
      assert.equal(history.changes.length, 15);
      assert(history.changes.every(({ by }) => by.client === null));
      const sql = yield* SqlClient.SqlClient;

      const [audited] =
        yield* sql`select count(*)::int as entries from hub_events where event_json::json->>'_tag'='LibraryTrashed'`;

      assert.equal(audited?.entries, 1);
    }),
  ),
);

test(
  "one save on a phone can rename, move and describe an item, and undo puts all of it back",
  run(() =>
    Effect.gen(function* () {
      const { change, undo } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const id = yield* savedFile(manuals);
      const tree = yield* readTree;

      const edit = yield* changed(
        yield* change([
          { _tag: "Rename", id, name: randomUUID(), was: "pump.md" },
          { _tag: "Move", id, to: { project: barn }, was: manuals },
          { _tag: "Rename", id, name: "Barn pump.md", was: "pump.md" },
          { _tag: "Describe", id, description: "Spare", was: null },
        ]),
      );

      assert.deepEqual(edit.items, [{ id, name: "Barn pump.md", path: ["Barn"] }]);
      const refused = yield* readRefusal(yield* undo(edit.change));
      assert.match(refused, {
        reason: "InAnotherProject",
        entries: [{ id, project: "Orchard", to: { folder: manuals } }],
      });

      const back = yield* changed(
        yield* change([
          { _tag: "Move", id, to: { folder: manuals }, was: yield* parentOf(id) },
          { _tag: "Rename", id, name: "pump.md", was: "Barn pump.md" },
        ]),
      );

      assert.equal(back.items[0]?.name, "pump.md");
      assert.deepEqual(
        (yield* readTree).filter((line) => !line.startsWith("Project/ ")),
        ["Project/", ...tree],
      );
    }),
  ),
);

test(
  "the hub refuses a phone's move that would share an item until the person accepts each new reader",
  run(() =>
    Effect.gen(function* () {
      const { change, undo, send } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const id = yield* savedFile(manuals);
      const first = yield* shareWith(barn, "Barn helper");
      const move = { _tag: "Move", id, to: { project: barn }, was: manuals };
      const body = { change: randomUUID(), steps: [move] };
      const tree = yield* readTree;

      const question = {
        reason: "ConfirmSharing",
        items: [{ id, name: "pump.md" }],
        clients: [{ id: first, label: "Barn helper" }],
      };

      assert.deepEqual(yield* readRefusal(yield* send("/changes", body)), question);
      assert.deepEqual(
        yield* readRefusal(yield* send("/changes", { ...body, accepted: [randomUUID()] })),
        question,
      );
      assert.deepEqual(yield* readTree, tree);

      const second = yield* shareWith(barn, "Second helper");
      const again = yield* readRefusal(yield* send("/changes", { ...body, accepted: [first] }));
      assert.match(again, { reason: "ConfirmSharing" });
      assert.deepEqual(yield* readTree, tree);

      const accepted = { ...body, accepted: [first, second] };
      yield* changed(yield* send("/changes", accepted));
      yield* changed(yield* send("/changes", body));
      assert.match(yield* readRefusal(yield* undo(body.change)), { reason: "InAnotherProject" });

      const loose = yield* newFolder("Loose");
      const note = yield* savedFile(loose, "note.md");

      const archived = yield* changed(yield* change([{ _tag: "Archive", id: note }]));
      assert(archived);
      assert.match(
        yield* readRefusal(yield* change([{ _tag: "Unarchive", id: note, to: { project: barn } }])),
        { reason: "ConfirmSharing", items: [{ id: note }] },
      );
    }),
  ),
);

test(
  "a retried edit, undo or comment from a phone is applied once",
  run(() =>
    Effect.gen(function* () {
      const { send, request, signedIn } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const id = yield* savedFile(manuals);

      const rename = {
        change: randomUUID(),
        steps: [{ _tag: "Rename", id, name: "Water pump.md", was: "pump.md" }],
      };

      const replies = yield* Effect.all(
        [send("/changes", rename), send("/changes", rename), send("/changes", rename)],
        { concurrency: 3 },
      );

      for (const reply of replies) {
        assert.match(yield* changed(reply), { change: rename.change, items: [{ id }] });
      }

      const revert = { change: randomUUID(), undo: rename.change };
      yield* changed(yield* send("/changes/undo", revert));
      yield* organize({ _tag: "Rename", id, name: "Bilge pump.md" });
      const total = yield* countRows("library_changes");
      yield* changed(yield* send("/changes/undo", revert));
      yield* changed(yield* send("/changes", rename));
      assert.equal(yield* countRows("library_changes"), total);
      assert((yield* readTree).includes("Project/Manuals/Bilge pump.md v1"));

      assert.deepEqual(
        yield* readRefusal(yield* send("/changes/undo", { ...revert, change: randomUUID() })),
        { reason: "ChangedSince", entries: [{ id, name: "Water pump.md" }] },
      );
      assert.deepEqual(
        yield* readRefusal(yield* send("/changes", { ...rename, steps: [{ _tag: "Trash", id }] })),
        { reason: "IdUsed" },
      );

      const path = `/items/${id}/comments`;
      const comment = { comment: randomUUID(), text: "Check the seal" };

      const posted = yield* Effect.all([send(path, comment), send(path, comment)], {
        concurrency: 2,
      });

      for (const reply of posted) {
        assert.match(yield* comments(reply), {
          rows: [{ id: comment.comment, text: "Check the seal", version: 1, by: null }],
        });
      }

      assert.equal(yield* countRows("library_comments"), 1);
      assert.deepEqual(yield* readRefusal(yield* send(path, { ...comment, text: "Other" })), {
        reason: "IdUsed",
      });

      const shown = yield* comments(yield* request(library + path, undefined, signedIn.secret));
      assert.equal(shown.rows.length, 1);
    }),
  ),
);

test(
  "a phone can describe a project's own folder, which refusals call by the project's name",
  run(() =>
    Effect.gen(function* () {
      const { request, change } = yield* phone;
      const id = yield* parentOf(yield* orchardFolder("Manuals"));
      const list = yield* folders(yield* request(`${library}/folders`));
      const name = list.rows.find((row) => row.id === id)?.name;
      assert(name);
      const describe = { _tag: "Describe", id, description: "Pumps", was: null };
      assert.match(yield* changed(yield* change([describe])), { items: [{ id }] });

      assert.deepEqual(yield* readRefusal(yield* change([describe])), {
        reason: "ChangedSince",
        entries: [{ id, name }],
      });
      assert.match(
        yield* readRefusal(yield* change([{ _tag: "Rename", id, name: "Grove", was: name }])),
        { reason: "ProjectFolder", id },
      );
    }),
  ),
);

test(
  "a phone is told when an item changed after it was shown, and nothing is overwritten",
  run(() =>
    Effect.gen(function* () {
      const { change } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const parts = yield* orchardFolder("Parts");
      const id = yield* savedFile(manuals);

      yield* organize(
        { _tag: "Rename", id, name: "Bilge pump.md" },
        { _tag: "Describe", id, description: "From an agent" },
        { _tag: "Move", id, to: { folder: parts } },
      ).pipe(asAgent);

      const tree = yield* readTree;
      const total = yield* countRows("library_changes");

      for (const step of [
        { _tag: "Rename", name: "Water pump.md", was: "pump.md" },
        { _tag: "Describe", description: "Mine", was: null },
        { _tag: "Move", to: { project: orchard }, was: manuals },
      ]) {
        assert.deepEqual(yield* readRefusal(yield* change([{ ...step, id }])), {
          reason: "ChangedSince",
          entries: [{ id, name: "Bilge pump.md" }],
        });
      }

      assert.deepEqual(yield* readTree, tree);
      assert.equal(yield* countRows("library_changes"), total);
      yield* organize({ _tag: "Trash", id });
      assert.deepEqual(yield* readRefusal(yield* change([{ _tag: "Pin", id, pinned: true }])), {
        reason: "NotInThisState",
        id,
        step: 0,
      });

      const other = yield* savedFile(manuals, "map.md");
      yield* savedFile(manuals, "plan.md");
      assert.match(
        yield* readRefusal(
          yield* change([{ _tag: "Rename", id: other, name: "plan.md", was: "map.md" }]),
        ),
        { reason: "NameTaken", name: "plan.md", step: 0 },
      );
      assert.match(yield* readRefusal(yield* change([{ _tag: "Trash", id: randomUUID() }])), {
        reason: "NotFound",
      });
    }),
  ),
);

test(
  "a phone can only undo the person's own renames, moves, descriptions, pins, archiving and Trash",
  run(() =>
    Effect.gen(function* () {
      const { undo } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const id = yield* savedFile(manuals);
      yield* save(
        { "pump.md": "Two" },
        { into: { folder: manuals }, details: { "pump.md": { replaces: { id, version: 1 } } } },
      );

      const edits = [
        yield* organize({ _tag: "SetIcon", id, icon: "leaf" }),
        yield* organize({ _tag: "SetFolder", id: manuals, keepTogether: true }),
        yield* organize({ _tag: "CreateFolder", id: randomUUID(), name: "New", in: null }),
        yield* organize({ _tag: "Trash", id, version: 1 }),
        yield* organize({ _tag: "Pin", id, pinned: true }, { _tag: "SetIcon", id, icon: "map" }),
        yield* organize({ _tag: "RestoreVersion", id, version: 1 }),
        yield* organize({ _tag: "Describe", id, description: "By an agent" }).pipe(asAgent),
      ];

      const tree = yield* readTree;

      for (const { change } of edits) {
        assert.deepEqual(yield* readRefusal(yield* undo(change)), {
          reason: "NotFound",
          id: change,
        });
      }

      assert.deepEqual(yield* readTree, tree);
      const pinned = yield* organize({ _tag: "Pin", id, pinned: false });
      yield* changed(yield* undo(pinned.change));
    }),
  ),
);

test(
  "a phone's sign-in can make only the edits it was given",
  run(() =>
    Effect.gen(function* () {
      const { change, send, reader, request, signedIn } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const id = yield* savedFile(manuals);
      const pin = { _tag: "Pin", id, pinned: true };
      const tree = yield* readTree;
      const total = yield* countRows("library_changes");

      for (const step of [
        { _tag: "CreateFolder", id: randomUUID(), name: "New", in: null },
        { _tag: "SetIcon", id, icon: "leaf" },
        { _tag: "SetFolder", id: manuals, keepTogether: true },
        { _tag: "SetPageValue", id, change: {} },
        { _tag: "Restore", id },
        { _tag: "RestoreVersion", id, version: 1 },
        { _tag: "Trash", id, version: 1 },
        { _tag: "Rename", id, name: "Other.md" },
      ]) {
        assert.equal((yield* change([pin, step])).status, 400);
      }

      for (const extra of [{ preview: true }, { agreed: true }, { note: "Hi" }, { unknown: 1 }]) {
        assert.equal((yield* change([pin], extra)).status, 400);
      }

      for (const method of ["PUT", "PATCH", "DELETE"]) {
        for (const path of ["/changes", `/items/${id}`, `/items/${id}/comments/${randomUUID()}`]) {
          const reply = yield* request(library + path, { method }, signedIn.secret);
          assert.equal(reply.status, 404);
        }
      }

      const attempts = [
        ["/changes", { change: randomUUID(), steps: [pin] }],
        ["/changes/undo", { change: randomUUID(), undo: randomUUID() }],
        [`/items/${id}/comments`, { comment: randomUUID(), text: "Hi" }],
        [`/items/${id}/comments/${randomUUID()}`, { resolved: true }],
      ] as const;

      const sql = yield* SqlClient.SqlClient;
      const other = UserId.make(randomUUID());
      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${other},'sam@example.test','Sam','admin',now())`;
      const stranger = yield* device(other, "mobile-organize");

      for (const [path, body] of attempts) {
        assert.deepEqual(yield* readRefusal(yield* send(path, body, reader.secret), 403), {
          reason: "SignInAgain",
        });
        assert.equal((yield* send(path, body, "a".repeat(43))).status, 401);
        const reply = yield* send(path, body, stranger.secret);
        assert([404, 409].includes(reply.status));
      }

      yield* disconnectDevice(owner, signedIn.id);

      for (const [path, body] of attempts) {
        const reply = yield* send(path, body);
        assert.equal(reply.status, 401);
        assert.equal(reply.headers.get("fleetfrog-sign-in"), "disconnected");
      }

      assert.deepEqual(yield* readTree, tree);
      assert.equal(yield* countRows("library_changes"), total);
      assert.equal(yield* countRows("library_comments"), 0);
    }),
  ),
);

test(
  "a disconnect wins over an edit the phone sent at the same moment",
  run(() =>
    Effect.gen(function* () {
      const { change, signedIn } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const id = yield* savedFile(manuals);
      const tree = yield* readTree;

      const [, reply] = yield* overlapWrites(
        disconnectDevice(owner, signedIn.id),
        change([{ _tag: "Trash", id }]),
      );

      assert.equal(reply.status, 401);
      assert.equal(reply.headers.get("fleetfrog-sign-in"), "disconnected");
      assert.deepEqual(yield* readTree, tree);
    }),
  ),
);

test(
  "a phone on a plain HTTP hub can edit with its own sign-in",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const origin = "http://pond.example.test";
      const { secret } = yield* device(owner, "mobile-organize", origin);
      const id = yield* savedFile(yield* orchardFolder("Manuals"));
      const body = postJson({ change: randomUUID(), steps: [{ _tag: "Pin", id, pinned: true }] });
      yield* changed(yield* request(`${library}/changes`, body, secret, origin));
      assert.equal((yield* request(`${library}/changes`, body, secret)).status, 401);
    }),
  ),
);

test(
  "a phone can read comments, resolve and reopen them, and comment on an older version",
  run(() =>
    Effect.gen(function* () {
      const { send, request, signedIn } = yield* phone;
      const manuals = yield* orchardFolder("Manuals");
      const id = yield* savedFile(manuals);
      yield* save(
        { "pump.md": "Two" },
        { into: { folder: manuals }, details: { "pump.md": { replaces: { id, version: 1 } } } },
      );
      yield* commentOnLibrary({ id, action: "add", text: "Needs a photo" }).pipe(asAgent);
      const path = `/items/${id}/comments`;
      const read = request(library + path, undefined, signedIn.secret);
      const [first] = (yield* comments(yield* read)).rows;
      assert(first);
      assert.match(first, { by: "Shed", version: 2, resolvedAt: null });

      for (const resolved of [true, true, false]) {
        const { rows } = yield* comments(yield* send(`${path}/${first.id}`, { resolved }));
        assert.equal(rows[0]?.resolvedAt !== null, resolved);
      }

      yield* comments(yield* send(path, { comment: randomUUID(), text: "Was wrong", version: 1 }));
      assert.deepEqual(
        yield* readRefusal(
          yield* send(path, { comment: randomUUID(), text: "Hi", version: 9 }),
          404,
        ),
        { reason: "LibraryVersionUnavailable" },
      );
      assert.equal((yield* send(path, { comment: randomUUID(), text: " " })).status, 400);
      yield* assertUnavailable(yield* send(`${path}/${randomUUID()}`, { resolved: true }));
      yield* organize({ _tag: "Trash", id });
      yield* assertUnavailable(yield* read);
      yield* assertUnavailable(yield* send(path, { comment: randomUUID(), text: "Hi" }));
    }),
  ),
);

test(
  "a phone can page through an item's versions and open an older one",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const manuals = yield* orchardFolder("Manuals");
      const id = yield* savedFile(manuals);

      for (let version = 1; version <= 51; version += 1) {
        yield* save(
          { "pump.md": `Edition ${version + 1}` },
          {
            into: { folder: manuals },
            details: { "pump.md": { replaces: { id, version } } },
            ...(version === 51 && { note: "Final" }),
          },
        );
      }

      const path = `${itemDetails(id)}/versions`;
      const newest = yield* versions(yield* request(path));
      assert.equal(newest.rows.length, 50);
      assert.match(newest.rows[0], { version: 52, note: "Final", by: null, files: 1 });
      assert(newest.next);
      const rest = yield* versions(yield* request(`${path}?after=${newest.next}`));
      assert.deepEqual(
        rest.rows.map(({ version }) => version),
        [2, 1],
      );
      assert.equal(rest.next, null);

      const first = yield* item(yield* request(`${path}/1`));
      assert.match(first, { version: 1, entry: { id }, files: [{ version: 1 }] });
      const url = first.files[0]?.url;
      assert(url);
      const content = yield* request(url);
      assert.equal(yield* Effect.promise(() => content.text()), "One");

      yield* organize({ _tag: "Trash", id, version: 1 });
      assert.deepEqual(yield* readRefusal(yield* request(`${path}/1`), 404), {
        reason: "LibraryVersionUnavailable",
      });
      assert.equal((yield* request(url)).status, 404);
      assert.equal((yield* request(`${path}?after=x`)).status, 400);
      assert.equal((yield* request(`${itemDetails(manuals)}/versions`)).status, 404);
      yield* organize({ _tag: "Trash", id });
      yield* assertUnavailable(yield* request(path));
      yield* assertUnavailable(yield* request(`${path}/2`));
      assert.equal((yield* request(path, undefined, null)).status, 401);
    }),
  ),
);

test(
  "an older version opened on a phone keeps its own kind, lead file and preview",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const folder = yield* newFolder("Pond pictures", { keepTogether: true });
      const into = { folder };
      yield* save({ "frog.svg": "<svg/>", "lily.svg": "<svg></svg>" }, { into });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into library_previews(version_id,media_type,data)
        select id,'image/png',${Buffer.from("preview")} from library_versions where item_id=${folder}`;
      const gallery = yield* item(yield* request(itemDetails(folder)));
      assert.match(gallery.entry.contents, { version: 1, kind: "gallery", files: 2 });
      assert(gallery.entry.previewUrl);

      yield* save({ "index.html": "<h1>Pond</h1>" }, { into });
      yield* organize({ _tag: "Rename", id: folder, name: "Pond site" });
      const website = yield* item(yield* request(itemDetails(folder)));
      assert.match(website, {
        entry: { contents: { version: 2, kind: "website", files: 3 }, previewUrl: null },
      });

      const older = yield* item(yield* request(`${itemDetails(folder)}/versions/1`));
      assert.deepEqual(older, {
        ...gallery,
        entry: {
          ...website.entry,
          contents: gallery.entry.contents,
          previewUrl: gallery.entry.previewUrl,
        },
      });
      assert.deepEqual(yield* item(yield* request(`${itemDetails(folder)}/versions/2`)), website);
    }),
  ),
);
