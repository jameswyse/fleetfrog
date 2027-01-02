import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";

import { Array as Arr, Effect, Schedule } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { Email } from "@fleetfrog/protocol/domain/user";
import {
  libraryPreviewAddress,
  maximumFileBytes,
  type FilesUnavailable,
  type LibrarySave,
} from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries, recordedEvents } from "../activity/testAuditLog.ts";
import { forgetFiles } from "./emptyLibrary.ts";
import { describe, librarySetup, newest, sha256, type Contents } from "./testLibrary.ts";

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);
const report = { "report.md": "# Lid report\n\nThe orchard lid fits.\n" };
const list = { sort: newest };

test(
  "storage and missing files need all projects, and hub totals need admin settings access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, save, owner, rpc, project, grant } = yield* librarySetup;
      const limited = yield* grant(owner, "read", [project]);
      yield* save({ "notes.md": "abc" });
      assert.equal(
        (yield* Effect.flip(limited.client("LibrarySpace", { all: false })))._tag,
        "Denied",
      );
      assert.equal((yield* Effect.flip(limited.client("MissingLibraryFiles", {})))._tag, "Denied");
      assert.match(yield* reader.client("LibrarySpace", { all: false }), {
        used: 3,
        storageAllowanceBytes: null,
      });
      assert.equal(
        (yield* Effect.flip(reader.client("LibrarySpace", { all: true })))._tag,
        "Denied",
      );
      assert.equal(
        (yield* rpc(owner, {
          _tag: "Update",
          id: reader.id,
          revision: 2,
          label: "Workshop",
          historyRead: false,
          projects: "all",
          settingsWrite: true,
        })).outcome,
        "Success",
      );
      assert.match(yield* reader.client("LibrarySpace", { all: true }), {
        used: 3,
        unavailable: null,
      });
    }),
  ),
);

const filesIn = (folder: string) =>
  Effect.promise(async () => {
    const entries = await fs.readdir(folder, { recursive: true, withFileTypes: true });

    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)))
      .filter((name) => !name.startsWith("."));
  });

const newItem = (contents: Contents, project: string | null = null): LibrarySave => ({
  save: randomUUID(),
  to: { _tag: "New", title: "Lid drawing", project },
  files: describe(contents),
});

test(
  "a version appears only once every file has arrived, with its original contents and names",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, start, put, download, libraryDirectory, project } =
        yield* librarySetup;

      const photo = new Uint8Array(700_000).fill(7);
      const contents = { "notes/size report.md": report["report.md"], "photo 100%.png": photo };
      const input = newItem(contents, project);
      const { address, item, waiting } = yield* start(editor.client, input);
      assert.deepEqual(waiting, Object.keys(contents));
      assert.match(yield* put(address, "photo 100%.png", photo), {
        _tag: "Uploading",
        address,
        waiting: ["notes/size report.md"],
      });
      assert.deepEqual((yield* dashboard("LibraryItems", list)).items, []);
      assert.equal(
        (yield* Effect.flip(dashboard("LibraryItem", { item })))._tag,
        "LibraryItemMissing",
      );
      const saved = yield* put(address, "notes/size report.md", report["report.md"]);
      assert.deepEqual(saved, { _tag: "Saved", save: input.save, item, version: 1 });

      assert.match(yield* dashboard("LibraryItems", list), {
        items: [
          {
            item,
            title: "Lid drawing",
            project,
            version: 1,
            kind: "document",
            files: 2,
            size: 700_000 + report["report.md"].length,
            savedBy: editor.id,
            source: null,
            filesMissing: false,
            lead: { path: "notes/size report.md", mediaType: "text/markdown" },
            excerpt: report["report.md"],
          },
        ],
        next: null,
      });

      const response = yield* download({ item, version: 1 }, "photo 100%.png");
      assert.equal(response.status, 200);
      assert.equal(
        sha256(new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))),
        sha256(photo),
      );

      const stored = yield* filesIn(path.join(libraryDirectory, "items", item));
      assert.deepEqual(stored.map((name) => name.split("/").slice(1).join("/")).toSorted(), [
        "notes/size report.md",
        "photo 100%.png",
      ]);
      assert.deepEqual(yield* filesIn(path.join(libraryDirectory, "incoming")), []);
    }),
  ),
);

test(
  "the owner sees which client saved each version, and other clients don't",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, save } = yield* librarySetup;
      const { item } = yield* save(report);
      yield* save(report, {
        client: dashboard,
        to: { _tag: "Version", item, expectedVersion: 1 },
      });

      const labels = (client: typeof dashboard) =>
        client("LibraryItem", { item }).pipe(
          Effect.map(({ versions }) => versions.map(({ savedByLabel }) => savedByLabel)),
        );

      assert.deepEqual(yield* labels(dashboard), [null, "Test client"]);
      assert.deepEqual(yield* labels(editor.client), [null, null]);
    }),
  ),
);

test(
  "a Library restored without its folder for incoming files still takes them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, libraryUpkeep, libraryDirectory } = yield* librarySetup;
      yield* save(report);
      yield* Effect.promise(() =>
        fs.rm(path.join(libraryDirectory, "incoming"), { recursive: true }),
      );

      yield* libraryUpkeep.sweep;
      yield* save({ "recording.bin": new Uint8Array(8 * 1024 * 1024) });
      yield* save(report);
    }),
  ),
);

test(
  "a client's save is recorded once, however many files it has or times it's sent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, start, put, sql } = yield* librarySetup;
      const contents = { "one.md": "One", "two.md": "Two", "three.md": "Three" };
      const input = newItem(contents);

      for (const [file, text] of Object.entries(contents)) {
        assert.deepEqual(yield* recordedEvents(sql, ["Library"]), []);
        const { address } = yield* start(editor.client, input);
        yield* put(address, file, text);
        yield* put(address, file, text);
      }

      assert.equal((yield* editor.client("StartLibrarySave", input))._tag, "Saved");

      const entries = yield* recordedEntries(sql, ["Library"]);
      assert.match(entries, [
        {
          event: { _tag: "LibraryVersionSaved" },
          by: { viaClient: true },
          detail: { name: "Lid drawing", version: 1 },
        },
      ]);
    }),
  ),
);

test(
  "trashing, restoring and erasing are each recorded once, including automatic erasure",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, libraryUpkeep, sql } = yield* librarySetup;
      const { item } = yield* save(report);
      const expired = yield* save(report);
      const whole = { item, version: null };
      const edit = { item, title: "Renamed report" };
      yield* dashboard("RestoreToLibrary", whole);
      yield* dashboard("EditLibraryItem", edit);
      yield* dashboard("EditLibraryItem", edit);
      yield* dashboard("TrashFromLibrary", whole);
      yield* dashboard("TrashFromLibrary", whole);
      yield* dashboard("RestoreToLibrary", whole);
      yield* dashboard("RestoreToLibrary", whole);
      yield* dashboard("TrashFromLibrary", whole);
      yield* dashboard("EraseFromLibrary", whole);
      yield* Effect.flip(dashboard("EraseFromLibrary", whole));
      yield* dashboard("TrashFromLibrary", { item: expired.item, version: null });
      yield* sql`update library_items set trashed_at=now()-interval '31 days' where trashed_at is not null`;
      yield* libraryUpkeep.sweep;
      yield* libraryUpkeep.sweep;

      assert.deepEqual(yield* recordedEvents(sql, ["Library"]), [
        "LibraryVersionSaved",
        "LibraryVersionSaved",
        "LibraryItemChanged",
        "LibraryTrashed",
        "LibraryRestored",
        "LibraryTrashed",
        "LibraryErased",
        "LibraryTrashed",
        "LibraryExpired",
      ]);
      assert.deepEqual((yield* recordedEntries(sql, ["Library"])).at(-1), {
        event: { _tag: "LibraryExpired" },
        by: null,
        detail: { name: "Lid drawing 2.md" },
      });
    }),
  ),
);

test(
  "the trash sweep records expired versions but leaves recent ones alone",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, libraryUpkeep, sql } = yield* librarySetup;
      const { item } = yield* save(report);

      for (const version of [1, 2]) {
        yield* save(
          { "report.md": String(version) },
          { to: { _tag: "Version", item, expectedVersion: version } },
        );
        yield* dashboard("TrashFromLibrary", { item, version });
      }

      yield* sql`update library_versions set trashed_at=now()-interval '31 days' where item_id=${item} and number=1`;
      yield* libraryUpkeep.sweep;
      yield* libraryUpkeep.sweep;
      const entries = yield* recordedEntries(sql, ["Library"]);

      assert.deepEqual(
        entries.filter(({ event }) => event._tag === "LibraryExpired"),
        [
          {
            event: { _tag: "LibraryExpired" },
            by: null,
            detail: { name: "Lid drawing.md", version: 1 },
          },
        ],
      );
    }),
  ),
);

test(
  "saves made from an out-of-date version are refused, even when both were started in time",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, save, start, put, libraryDirectory, libraryUpkeep } =
        yield* librarySetup;

      const { item } = yield* save(report);

      const next = (text: string) => ({
        save: randomUUID(),
        to: { _tag: "Version", item, expectedVersion: 1, title: `Lid ${text}` } as const,
        files: describe({ "report.md": text }),
      });

      const [first, second] = [next("first"), next("second")];
      const firstUpload = yield* start(editor.client, first);
      const secondUpload = yield* start(editor.client, second);
      assert.match(yield* put(firstUpload.address, "report.md", "first"), {
        _tag: "Saved",
        version: 2,
      });
      assert.match(yield* put(secondUpload.address, "report.md", "second"), {
        _tag: "LibraryVersionOutOfDate",
        latest: 2,
      });
      assert.match(yield* Effect.flip(editor.client("StartLibrarySave", next("third"))), {
        _tag: "LibraryVersionOutOfDate",
        latest: 2,
      });
      const { title, versions } = yield* dashboard("LibraryItem", { item });
      assert.equal(title, "Lid first.md");
      assert.deepEqual(
        versions.map(({ version }) => version),
        [2, 1],
      );
      yield* libraryUpkeep.sweep;
      assert.equal((yield* filesIn(path.join(libraryDirectory, "items", item))).length, 2);
    }),
  ),
);

test(
  "an interrupted save can be retried, and a damaged or undeclared file is refused",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, start, put, project, grant, owner } = yield* librarySetup;
      const contents = { "a.txt": "first file", "b.txt": "second file" };
      const input = newItem(contents);
      const { address, item } = yield* start(editor.client, input);
      assert.equal((yield* put(address, "a.txt", "fIrst file"))._tag, "LibraryUploadDamaged");
      assert.equal((yield* put(address, "a.txt", "first"))._tag, "LibraryUploadDamaged");
      assert.equal(
        (yield* put(address, "a.txt", "first file and more"))._tag,
        "LibraryUploadDamaged",
      );
      assert.equal((yield* put(address, "../a.txt", "first file"))._tag, "LibraryFileUnexpected");
      assert.equal((yield* put(address, "c.txt", "first file"))._tag, "LibraryFileUnexpected");
      yield* put(address, "a.txt", contents["a.txt"]);

      const retried = yield* start(editor.client, input);
      assert.match(retried, { item, waiting: ["b.txt"] });
      assert.equal((yield* put(address, "b.txt", contents["b.txt"]))._tag, "LibraryUploadClosed");
      assert.match(yield* put(retried.address, "a.txt", contents["a.txt"]), { waiting: ["b.txt"] });
      yield* put(retried.address, "b.txt", contents["b.txt"]);
      const saved = { _tag: "Saved", save: input.save, item, version: 1 } as const;
      assert.deepEqual(yield* editor.client("StartLibrarySave", input), saved);

      for (const [client, changed] of [
        [editor.client, { ...input, to: { ...input.to, title: "Another title" } }],
        [dashboard, input],
      ] as const) {
        assert.equal((yield* Effect.flip(client("StartLibrarySave", changed)))._tag, "Conflict");
      }

      const unchecked = {
        ...newItem(contents, project),
        files: [{ path: "a.txt", size: 10 }] as const,
      };

      assert.match(yield* Effect.flip(editor.client("StartLibrarySave", unchecked)), {
        _tag: "LibraryChecksumNeeded",
        path: "a.txt",
      });
      const byHand = yield* start(dashboard, unchecked);
      assert.equal((yield* put(byHand.address, "a.txt", "first file"))._tag, "Saved");

      const cancelled = yield* start(editor.client, newItem(contents));
      const other = yield* grant(owner, "edit");
      yield* other.client("CancelLibrarySave", { save: cancelled.save });
      assert.match(yield* put(cancelled.address, "b.txt", contents["b.txt"]), {
        waiting: ["a.txt"],
      });
      yield* editor.client("CancelLibrarySave", { save: cancelled.save });
      assert.equal(
        (yield* put(cancelled.address, "a.txt", contents["a.txt"]))._tag,
        "LibraryUploadClosed",
      );
    }),
  ),
);

test(
  "a file still arriving when its save is cancelled, its item deleted or its client revoked is never published",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, start, put, beginPut, download, dashboard, libraryUpkeep, sql } =
        yield* librarySetup;

      const contents = { "a.txt": "first file", "b.txt": "second file" };
      const input = newItem(contents);
      const cancelled = yield* start(editor.client, input);
      const arriving = yield* beginPut(cancelled.address, "a.txt", contents["a.txt"]);
      yield* editor.client("CancelLibrarySave", input);
      const again = yield* start(editor.client, input);
      assert.equal((yield* arriving.finish)._tag, "LibraryUploadClosed");
      assert.match(yield* put(again.address, "b.txt", contents["b.txt"]), { waiting: ["a.txt"] });
      yield* put(again.address, "a.txt", contents["a.txt"]);
      yield* libraryUpkeep.sweep;
      const response = yield* download({ item: again.item, version: 1 }, "a.txt");
      assert.equal(yield* Effect.promise(() => response.text()), contents["a.txt"]);

      const late = yield* start(editor.client, {
        ...newItem(report),
        to: {
          _tag: "Version",
          item: again.item,
          expectedVersion: 1,
          title: "Renamed too late",
        },
      });

      const arrivingLate = yield* beginPut(late.address, "report.md", report["report.md"]);
      const deleted = { item: again.item, version: null };
      yield* dashboard("TrashFromLibrary", deleted);
      assert.equal((yield* arrivingLate.finish)._tag, "LibraryItemMissing");
      yield* dashboard("RestoreToLibrary", deleted);
      assert.match(yield* dashboard("LibraryItem", { item: again.item }), {
        title: "Lid drawing",
        shown: { version: 1 },
      });

      const revoked = yield* start(editor.client, newItem(report));
      const arrivingLater = yield* beginPut(revoked.address, "report.md", report["report.md"]);
      yield* sql`delete from project_grants where id=${editor.id}`;
      assert.equal((yield* arrivingLater.finish)._tag, "LibraryUploadClosed");
      assert.deepEqual(
        (yield* dashboard("LibraryItems", list)).items.map(({ item }) => item),
        [again.item],
      );
    }),
  ),
);

test(
  "a person and their editor share one allowance, even while their saves are uploading",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, editor, users, owner, socket, save, sql, libraryUpkeep } =
        yield* librarySetup;

      const [account] = yield* users.records;
      assert(account);
      const userId = account.id;
      const auth = { headers: { cookie: owner } };
      const usage = socket.ReadLibraryStorage({ userId }, auth);
      assert.deepEqual(yield* usage, { used: 0, storageAllowanceBytes: null });
      yield* socket.UpdateUser(
        {
          userId,
          email: Email.make(account.email),
          displayName: account.displayName,
          role: account.role,
          storageAllowanceBytes: 4,
        },
        auth,
      );
      const files = { "note.txt": "1234" };
      const first = newItem(files);
      const second = newItem(files);

      const replies = yield* Effect.forEach(
        [dashboard("StartLibrarySave", first), editor.client("StartLibrarySave", second)],
        (request) =>
          request.pipe(
            Effect.catchTag("LibraryAllowanceExceeded", Effect.succeed),
            Effect.map(({ _tag }) => _tag),
          ),
        { concurrency: "unbounded" },
      );

      assert.deepEqual(replies.toSorted(), ["LibraryAllowanceExceeded", "Uploading"]);
      assert.deepEqual(yield* usage, { used: 0, storageAllowanceBytes: 4 });
      const fromDashboard = replies[0] === "Uploading";
      const client = fromDashboard ? dashboard : editor.client;
      const input = fromDashboard ? first : second;
      assert.equal((yield* client("StartLibrarySave", input))._tag, "Uploading");
      yield* client("CancelLibrarySave", { save: input.save });
      const abandoned = newItem(files);
      yield* dashboard("StartLibrarySave", abandoned);
      yield* sql`update library_uploads set expires_at=clock_timestamp()-interval '1 minute' where id=${abandoned.save}`;
      yield* libraryUpkeep.sweep;
      yield* save(files);
      assert.deepEqual(yield* usage, { used: 4, storageAllowanceBytes: 4 });
    }),
  ),
);

test(
  "old versions and trash count until erased and reducing an allowance leaves files intact",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, users, owner, socket, save, signIn, grant, download } =
        yield* librarySetup;

      const [account] = yield* users.records;
      assert(account);
      const userId = account.id;
      const auth = { headers: { cookie: owner } };
      const usage = socket.ReadLibraryStorage({ userId }, auth);

      const setAllowance = (storageAllowanceBytes: number | null) =>
        socket.UpdateUser(
          {
            userId,
            email: Email.make(account.email),
            displayName: account.displayName,
            role: account.role,
            storageAllowanceBytes,
          },
          auth,
        );

      const files = { "note.txt": "1234" };
      const first = yield* save(files);
      const item = first.item;
      yield* save({ "note.txt": "5678" }, { to: { _tag: "Version", item, expectedVersion: 1 } });
      yield* setAllowance(3);
      assert.equal(
        (yield* Effect.flip(dashboard("StartLibrarySave", newItem(files))))._tag,
        "LibraryAllowanceExceeded",
      );
      assert.equal((yield* download(first, "note.txt")).status, 200);
      yield* dashboard("TrashFromLibrary", { item, version: null });
      assert.deepEqual(yield* usage, { used: 8, storageAllowanceBytes: 3 });
      yield* setAllowance(8);
      assert.equal(
        (yield* Effect.flip(dashboard("StartLibrarySave", newItem(files))))._tag,
        "LibraryAllowanceExceeded",
      );
      const cookie = yield* signIn("other", "user");
      const other = (yield* users.records).find((u) => u.id !== userId);
      assert(other);
      assert.equal(
        (yield* Effect.flip(socket.ReadLibraryStorage({ userId }, { headers: { cookie } })))._tag,
        "Forbidden",
      );
      assert.equal(
        (yield* Effect.flip(socket.ReadLibraryUsage(undefined, { headers: { cookie } })))._tag,
        "Forbidden",
      );
      yield* save(files, { client: (yield* grant(cookie, "edit")).client });

      for (const headers of [auth.headers, { cookie }]) {
        assert.deepEqual(yield* socket.ReadLibraryStorage({ userId: other.id }, { headers }), {
          used: 4,
          storageAllowanceBytes: null,
        });
      }

      yield* dashboard("EraseFromLibrary", { item, version: null });
      assert.deepEqual(yield* usage, { used: 0, storageAllowanceBytes: 8 });
      yield* setAllowance(0);
      assert.equal(
        (yield* Effect.flip(dashboard("StartLibrarySave", newItem(files))))._tag,
        "LibraryAllowanceExceeded",
      );
      yield* setAllowance(null);
      yield* save(files);
    }),
  ),
);

test(
  "saves started together can't promise more space than the storage can spare",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, save, libraryDirectory, librarySettings } = yield* librarySetup;
      yield* save(report);
      yield* librarySettings.update({ maximumFileBytes: maximumFileBytes.highest });
      const { bavail, bsize } = yield* Effect.promise(() => fs.statfs(libraryDirectory));
      const size = Math.floor(bavail * bsize * 0.06);

      const file = (index: number) => ({ path: `${index}.bin`, size, sha256: sha256("") });
      const files = [file(0), ...Arr.makeBy(9, (index) => file(index + 1))] as const;

      const replies = yield* Effect.forEach(
        Arr.range(1, 4),
        () =>
          editor.client("StartLibrarySave", { ...newItem(report), files }).pipe(
            Effect.catchTag("LibraryFull", Effect.succeed),
            Effect.map(({ _tag }) => _tag),
          ),
        { concurrency: "unbounded" },
      );

      assert.deepEqual(replies.toSorted(), [
        "LibraryFull",
        "LibraryFull",
        "LibraryFull",
        "Uploading",
      ]);
    }),
  ),
);

test(
  "a new version asks only for the files that changed, and keeps the others when the old one goes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, save, start, put, download, libraryDirectory } =
        yield* librarySetup;

      const { item } = yield* save({ ...report, "photos/lid.png": png });
      const changed = { "report.md": "# Lid report\n\nThe lid is loose.\n", "photos/lid.png": png };

      const { address, waiting } = yield* start(editor.client, {
        save: randomUUID(),
        to: { _tag: "Version", item, expectedVersion: 1 },
        files: describe(changed),
      });

      assert.deepEqual(waiting, ["report.md"]);
      assert.match(yield* put(address, "report.md", changed["report.md"]), {
        _tag: "Saved",
        version: 2,
      });

      yield* dashboard("TrashFromLibrary", { item, version: 1 });
      yield* dashboard("EraseFromLibrary", { item, version: 1 });

      yield* filesIn(path.join(libraryDirectory, "items", item)).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("20 millis"),
          until: (files) => files.length === 2,
        }),
        Effect.timeout("5 seconds"),
      );

      const photo = yield* download({ item, version: 2 }, "photos/lid.png");
      assert.equal(photo.status, 200);
      assert.deepEqual(new Uint8Array(yield* Effect.promise(() => photo.arrayBuffer())), png);

      const again = yield* dashboard("StartLibrarySave", {
        save: randomUUID(),
        to: { _tag: "Version", item, expectedVersion: 2 },
        files: describe(changed),
      });

      assert.match(again, { _tag: "Saved", version: 3 });
      assert.equal((yield* dashboard("LibraryItem", { item })).title, "Lid drawing");
      const found = yield* dashboard("LibraryItems", { ...list, text: "lid is loose" });
      assert.equal(found.items.length, 1);
    }),
  ),
);

test(
  "a web page that stays the same in a new version is still searched by the text people see",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save } = yield* librarySetup;
      const page = { "pond.html": "<style>.reeds{}</style><p>Water <i>lilies</i></p>" };
      const { item } = yield* save(page);

      const next = yield* dashboard("StartLibrarySave", {
        save: randomUUID(),
        to: { _tag: "Version", item, expectedVersion: 1 },
        files: describe(page),
      });

      assert.match(next, { _tag: "Saved", version: 2 });
      assert.match(yield* dashboard("LibraryItems", { ...list, text: "water lilies" }), {
        items: [{ item, version: 2 }],
      });
      assert.deepEqual((yield* dashboard("LibraryItems", { ...list, text: "reeds" })).items, []);
    }),
  ),
);

test(
  "an item keeps its picture in a new version until the file it shows changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save } = yield* librarySetup;
      const manual = { "manual.pdf": "%PDF-1.4 one", "notes.txt": "Check the lid." };
      const { item } = yield* save(manual);
      const image = { mediaType: "image/png", data: png } as const;
      yield* dashboard("SaveLibraryPreview", { item, version: 1, image });

      const savedWith = (contents: Contents, expectedVersion: number) =>
        save(contents, { to: { _tag: "Version", item, expectedVersion } }).pipe(
          Effect.andThen(dashboard("LibraryItem", { item })),
          Effect.map(({ shown }) => shown.preview),
        );

      assert.equal(yield* savedWith({ ...manual, "notes.txt": "Lid checked." }, 1), true);
      assert.equal(yield* savedWith({ ...manual, "manual.pdf": "%PDF-1.4 two" }, 2), false);
    }),
  ),
);

test(
  "a glTF or GLB model doesn't keep its picture in a new version when a file it reads changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save } = yield* librarySetup;
      const image = { mediaType: "image/png", data: png } as const;

      for (const model of ["pump.gltf", "pump.glb"]) {
        const pump = { [model]: '{"buffers":[{"uri":"pump.bin"}]}', "pump.bin": "one" };
        const { item } = yield* save(pump);
        yield* dashboard("SaveLibraryPreview", { item, version: 1, image });

        yield* save(
          { ...pump, "pump.bin": "two" },
          { to: { _tag: "Version", item, expectedVersion: 1 } },
        );

        assert.equal((yield* dashboard("LibraryItem", { item })).shown.preview, false);
      }
    }),
  ),
);

test(
  "a save asks for an unchanged file it can't read",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, save, start, put, libraryDirectory } = yield* librarySetup;
      const { item } = yield* save({ ...report, "lid.png": png });
      const folder = path.join(libraryDirectory, "items", item);
      const stored = (yield* filesIn(folder)).find((name) => name.endsWith("lid.png"));
      assert(stored);
      const photo = path.join(folder, stored);
      yield* Effect.promise(() => fs.rename(photo, `${photo}.away`));

      const input = {
        save: randomUUID(),
        to: { _tag: "Version", item, expectedVersion: 1 } as const,
        files: describe({ "report.md": "# Lid", "lid.png": png }),
      };

      const { address, waiting } = yield* start(editor.client, input);
      assert.deepEqual(waiting, ["report.md", "lid.png"]);
      yield* put(address, "lid.png", png);
      assert.match(yield* put(address, "report.md", "# Lid"), {
        _tag: "Saved",
        version: 2,
      });
    }),
  ),
);

test(
  "simultaneous uploads of one undeclared file can't leave contents that don't match its checksum",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, start, put, download } = yield* librarySetup;
      const input = { ...newItem(report), files: [{ path: "a.txt", size: 8 }] as const };
      const { address, item } = yield* start(dashboard, input);

      const contents = ["contentA", "contentB", "contentC", "contentD"];
      const checksums = new Map(contents.map((content) => [`"${sha256(content)}"`, content]));

      const replies = yield* Effect.forEach(contents, (content) => put(address, "a.txt", content), {
        concurrency: "unbounded",
      });

      assert(replies.some(({ _tag }) => _tag === "Saved"));
      const response = yield* download({ item, version: 1 }, "a.txt");
      const served = yield* Effect.promise(() => response.text());
      assert.equal(checksums.get(response.headers.get("etag") ?? ""), served);
    }),
  ),
);

test(
  "a client limited to one project can't learn that other items exist",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        editor,
        reader,
        dashboard,
        grant,
        owner,
        signIn,
        create,
        project,
        save,
        put,
        start,
        download,
        request,
        sql,
      } = yield* librarySetup;

      const other = randomUUID();
      yield* create(other, editor.client, "remote:example.test/other");

      const limited = yield* grant(owner, "read", [project]);

      const saveTo = (to: string | null, title: string) =>
        save(report, { to: { _tag: "New", title, project: to } });

      const mine = yield* saveTo(project, "Mine");
      const hidden = [yield* saveTo(other, "Other"), yield* saveTo(null, "No project")];
      const image = { mediaType: "image/png", data: png } as const;

      for (const { item, version } of [mine, ...hidden]) {
        yield* dashboard("SaveLibraryPreview", { item, version, image });
      }

      const { client, env } = limited;
      const headers = { authorization: `Bearer ${env.FLEETFROG_TOKEN}` };
      const seen = yield* client("LibraryItems", { ...list, text: "orchard lid" });
      assert.deepEqual(
        seen.items.map(({ item }) => item),
        [mine.item],
      );
      assert.equal((yield* reader.client("LibraryItems", list)).items.length, 3);
      assert.deepEqual(yield* client("LibraryCounts", {}), [
        {
          kind: "document",
          project,
          folder: null,
          machine: null,
          items: 1,
          latest: seen.items[0]?.savedAt ?? "",
        },
      ]);
      assert.deepEqual(yield* client("LibraryNeighbours", { ...list, item: mine.item }), {
        previous: null,
        next: null,
        position: 1,
        total: 1,
      });
      assert.equal((yield* download(mine, "report.md", { headers })).status, 200);
      const preview = yield* request(libraryPreviewAddress(mine.item, 1), { headers });
      assert.equal(preview.status, 200);
      assert(preview.headers.get("cache-control")?.includes("no-cache"));

      const missing = randomUUID();
      const absent = yield* Effect.flip(client("LibraryItem", { item: missing }));

      for (const { item } of hidden) {
        assert.deepEqual(yield* Effect.flip(client("LibraryItem", { item })), absent);
        assert.deepEqual(yield* Effect.flip(client("LibraryItem", { item, version: 9 })), absent);
        assert.equal(
          (yield* Effect.flip(client("LibraryNeighbours", { ...list, item })))._tag,
          "LibraryItemMissing",
        );

        const refused = yield* download({ item, version: 1 }, "report.md", { headers });
        const nothing = yield* download({ item: missing, version: 1 }, "report.md", { headers });
        assert.equal(refused.status, 404);
        assert.deepEqual(
          [...refused.headers].filter(([name]) => name !== "date"),
          [...nothing.headers].filter(([name]) => name !== "date"),
        );
        assert.equal((yield* request(libraryPreviewAddress(item, 1), { headers })).status, 404);
      }

      const stranger = yield* signIn("stranger");
      assert.equal(
        (yield* download(mine, "report.md", { headers: { cookie: stranger } })).status,
        404,
      );
      assert.equal((yield* download(mine, "report.md", { headers: {} })).status, 401);

      for (const refused of [client, reader.client]) {
        assert.equal(
          (yield* Effect.flip(refused("StartLibrarySave", newItem(report))))._tag,
          "Denied",
        );

        for (const change of [
          "TrashFromLibrary",
          "RestoreToLibrary",
          "EraseFromLibrary",
        ] as const) {
          assert.equal(
            (yield* Effect.flip(refused(change, { item: mine.item, version: null })))._tag,
            "Denied",
          );
        }
      }

      const target = { item: mine.item, version: null };

      for (const { item } of [...hidden, mine]) {
        yield* editor.client("TrashFromLibrary", { item, version: null });
      }

      assert.match(yield* client("LibraryTrash", {}), [target]);
      assert.equal((yield* reader.client("LibraryTrash", {})).length, 3);
      assert.equal((yield* Effect.flip(editor.client("EraseFromLibrary", target)))._tag, "Denied");
      yield* editor.client("RestoreToLibrary", target);
      assert.deepEqual(yield* client("LibraryTrash", {}), []);
      assert.equal((yield* client("LibraryItem", { item: mine.item })).item, mine.item);

      const changed = (yield* recordedEntries(sql, ["Library"])).filter(
        ({ event }) => event._tag === "LibraryTrashed" || event._tag === "LibraryRestored",
      );

      assert.equal(changed.length, 4);
      assert(changed.every(({ by }) => by?.viaClient));

      const upload = yield* start(editor.client, newItem(report));
      yield* sql`delete from project_grants where id=${editor.id}`;
      assert.equal(
        (yield* put(upload.address, "report.md", report["report.md"]))._tag,
        "LibraryUploadClosed",
      );
    }),
  ),
);

test(
  "saved files are served so that none of them can run as the dashboard",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, download, request, owner } = yield* librarySetup;
      const script = "<script>fetch('/client')</script>";

      const saved = yield* save({
        "index.html": script,
        "drawing.svg": `<svg xmlns="http://www.w3.org/2000/svg">${script}</svg>`,
        "notes.md": script,
        "manual.pdf": "%PDF-1.7",
        "tool.js": "alert(1)",
        "sync.py": script,
        "chime.mp3": script,
        "unknown.xhtml": script,
        "orders.xlsx": script,
        "guide.docx": script,
        'quote".bin': "bytes",
      });

      const expected = {
        "index.html": ["text/plain; charset=utf-8", "inline"],
        "drawing.svg": ["image/svg+xml", "inline"],
        "notes.md": ["text/plain; charset=utf-8", "inline"],
        "manual.pdf": ["application/pdf", "inline"],
        "tool.js": ["text/plain; charset=utf-8", "inline"],
        "sync.py": ["text/plain; charset=utf-8", "inline"],
        "chime.mp3": ["audio/mpeg", "inline"],
        "unknown.xhtml": ["application/octet-stream", "attachment"],
        "orders.xlsx": ["application/octet-stream", "attachment"],
        "guide.docx": ["application/octet-stream", "attachment"],
        'quote".bin': ["application/octet-stream", "attachment"],
      } as const;

      for (const [name, [type, shown]] of Object.entries(expected)) {
        const { headers, status } = yield* download(saved, name);
        assert.equal(status, 200);
        assert.equal(headers.get("content-type"), type);
        assert.equal(headers.get("content-disposition")?.split(";")[0], shown);
        const attached = yield* download(saved, name, {}, "?download");
        assert.equal(attached.headers.get("content-disposition")?.split(";")[0], "attachment");
      }

      const responses = [
        yield* download(saved, "drawing.svg"),
        yield* download(saved, "missing.svg"),
        yield* download(saved, "drawing.svg", { headers: {} }),
        yield* download(saved, "drawing.svg", { headers: { cookie: owner, range: "bytes=999-" } }),
        yield* request(`/library-files/not-an-item/1/drawing.svg`, { headers: { cookie: owner } }),
        yield* request(libraryPreviewAddress(saved.item, 1), { headers: { cookie: owner } }),
      ];

      assert.deepEqual(
        responses.map(({ status }) => status),
        [200, 404, 401, 416, 404, 404],
      );

      for (const { headers } of responses) {
        const policy = headers.get("content-security-policy") ?? "";
        assert(policy.split("; ").includes("sandbox"));
        assert(policy.split("; ").includes("default-src 'none'"));
        assert.equal(headers.get("x-content-type-options"), "nosniff");
        assert.equal(headers.get("cross-origin-resource-policy"), "same-origin");
      }
    }),
  ),
);

test(
  "part of a file can be requested, and an unchanged file isn't sent again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { save, download, owner, libraryDirectory } = yield* librarySetup;
      const saved = yield* save({ "clip.mp4": "0123456789" });

      const get = Effect.fnUntraced(function* (
        headers: Record<string, string>,
        init: RequestInit = {},
      ) {
        const response = yield* download(saved, "clip.mp4", {
          ...init,
          headers: { cookie: owner, ...headers },
        });

        return [
          response.status,
          response.headers.get("content-range"),
          yield* Effect.promise(() => response.text()),
        ];
      });

      const etag = `"${sha256("0123456789")}"`;
      assert.deepEqual(yield* get({ range: "bytes=2-5" }), [206, "bytes 2-5/10", "2345"]);
      assert.deepEqual(yield* get({ range: "bytes=7-" }), [206, "bytes 7-9/10", "789"]);
      assert.deepEqual(yield* get({ range: "bytes=-3" }), [206, "bytes 7-9/10", "789"]);
      assert.deepEqual(yield* get({ range: "bytes=8-99" }), [206, "bytes 8-9/10", "89"]);
      assert.deepEqual(yield* get({ range: "bytes=10-" }), [416, "bytes */10", ""]);
      assert.deepEqual(yield* get({ range: "bytes=0-1,4-5" }), [200, null, "0123456789"]);
      assert.deepEqual(yield* get({ range: "bytes=2-5", "if-range": '"old"' }), [
        200,
        null,
        "0123456789",
      ]);
      assert.deepEqual(yield* get({ range: "bytes=2-5", "if-range": etag }), [
        206,
        "bytes 2-5/10",
        "2345",
      ]);
      assert.deepEqual(yield* get({ "if-none-match": etag }), [304, null, ""]);
      assert.deepEqual(yield* get({}, { method: "HEAD" }), [200, null, ""]);

      const [clip] = yield* filesIn(libraryDirectory);
      assert(clip);
      yield* Effect.promise(() => fs.truncate(path.join(libraryDirectory, clip), 5));
      assert.equal((yield* get({}, { method: "HEAD" }))[0], 404);
    }),
  ),
);

test(
  "deleted items wait in the trash, and erasing them removes their files and nothing a link points to",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, dashboard, save, download, libraryDirectory, libraryUpkeep, sql } =
        yield* librarySetup;

      const saved = yield* save(report);
      const { item } = saved;
      const only = { item, version: 1 };
      assert.equal(
        (yield* Effect.flip(dashboard("TrashFromLibrary", only)))._tag,
        "LibraryOnlyVersion",
      );
      yield* save({ "report.md": "Second" }, { to: { _tag: "Version", item, expectedVersion: 1 } });
      assert.equal(
        (yield* Effect.flip(dashboard("EraseFromLibrary", only)))._tag,
        "LibraryVersionMissing",
      );
      yield* dashboard("TrashFromLibrary", only);
      assert.equal(
        (yield* Effect.flip(reader.client("LibraryItem", only)))._tag,
        "LibraryVersionMissing",
      );
      assert.match(yield* dashboard("LibraryTrash", {}), [{ item, version: 1, versions: 1 }]);
      const inTrash = yield* dashboard("LibraryItem", only);
      assert.match(inTrash, { trashedVersion: { version: 1 }, versions: [{ version: 2 }] });
      assert.equal(inTrash.versions.length, 1);
      assert.equal((yield* download(saved, "report.md")).status, 200);

      const asReader = {
        headers: { authorization: `Bearer ${reader.env.FLEETFROG_TOKEN}` },
      };

      assert.equal((yield* download(saved, "report.md", asReader)).status, 404);
      yield* dashboard("RestoreToLibrary", only);
      assert.equal((yield* dashboard("LibraryItem", { item })).versions.length, 2);
      yield* dashboard("TrashFromLibrary", { item, version: 2 });
      assert.match(yield* dashboard("LibraryItem", { item }), {
        lastVersion: 2,
        shown: { version: 1 },
      });
      assert(!Object.hasOwn(yield* reader.client("LibraryItem", { item }), "lastVersion"));
      yield* dashboard("RestoreToLibrary", { item, version: 2 });

      const whole = { item, version: null };
      yield* dashboard("TrashFromLibrary", whole);
      assert.match(yield* Effect.flip(dashboard("RestoreToLibrary", { item, version: 2 })), {
        _tag: "LibraryItemMissing",
      });
      assert.deepEqual((yield* reader.client("LibraryItems", list)).items, []);
      assert.equal(
        (yield* Effect.flip(reader.client("LibraryItem", { item })))._tag,
        "LibraryItemMissing",
      );
      assert.equal((yield* download(saved, "report.md", asReader)).status, 404);
      assert.equal((yield* download(saved, "report.md")).status, 200);
      assert((yield* dashboard("LibraryItem", { item })).trashedAt);
      assert.match(
        yield* Effect.flip(
          editor.client("StartLibrarySave", {
            ...newItem(report),
            to: { _tag: "Version", item, expectedVersion: 2 },
          }),
        ),
        { _tag: "LibraryItemMissing" },
      );

      const kept = yield* save({ ...report, "photos/lid/top.txt": "The top" });
      yield* dashboard("TrashFromLibrary", { item: kept.item, version: null });
      yield* sql`update library_items set trashed_at=now()-interval '29 days' where id=${kept.item}`;
      yield* sql`update library_items set trashed_at=now()-interval '31 days' where id=${item}`;
      yield* libraryUpkeep.sweep;
      assert.match(yield* dashboard("LibraryTrash", {}), [{ item: kept.item }]);
      const items = path.join(libraryDirectory, "items");
      assert.deepEqual(yield* Effect.promise(() => fs.readdir(items)), [kept.item]);

      const elsewhere = path.join(libraryDirectory, "elsewhere");
      const folder = path.join(items, kept.item);
      const [version] = yield* Effect.promise(() => fs.readdir(folder));
      assert(version);
      yield* Effect.promise(() => fs.rename(path.join(folder, version), elsewhere));
      yield* Effect.promise(() => fs.symlink(elsewhere, path.join(folder, version)));
      const linked = yield* filesIn(elsewhere);

      yield* dashboard("EraseFromLibrary", { item: kept.item, version: null });
      yield* libraryUpkeep.sweep;
      assert.deepEqual(yield* Effect.promise(() => fs.readdir(items)), []);
      assert.deepEqual(yield* filesIn(elsewhere), linked);
    }),
  ),
);

test(
  "when the storage goes away, files are refused, nothing is written or erased, and lists still work",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, save, start, put, download, libraryDirectory, libraryUpkeep } =
        yield* librarySetup;

      assert.match(yield* dashboard("LibraryStatus", {}), { unavailable: null });
      const saved = yield* save(report);
      const erased = yield* save(report);
      const upload = yield* start(editor.client, newItem(report));
      const target = { item: erased.item, version: null };
      const away = `${libraryDirectory}-away`;
      yield* Effect.promise(() => fs.rename(libraryDirectory, away));

      const refuse = Effect.fnUntraced(function* (reason: FilesUnavailable) {
        const unavailable = { _tag: "LibraryUnavailable", reason } as const;
        assert.match(yield* dashboard("LibraryStatus", {}), { unavailable: reason });
        assert.match(yield* editor.client("LibrarySpace", { all: false }), { unavailable: reason });
        assert.match(
          yield* Effect.flip(editor.client("StartLibrarySave", newItem(report))),
          unavailable,
        );
        assert.match(yield* put(upload.address, "report.md", report["report.md"]), unavailable);
        assert.match(yield* Effect.flip(libraryUpkeep.sweep), unavailable);
      });

      yield* refuse("NotFound");
      assert.equal((yield* download(saved, "report.md")).status, 503);
      yield* Effect.promise(() => fs.mkdir(libraryDirectory));
      yield* refuse("NotFound");
      assert.deepEqual(yield* Effect.promise(() => fs.readdir(libraryDirectory)), []);

      const mark = (text: string) =>
        Effect.promise(() => fs.writeFile(path.join(libraryDirectory, ".fleetfrog-library"), text));

      yield* mark("");
      yield* refuse("NotFound");
      yield* mark(randomUUID());
      yield* refuse("AnotherLibrary");
      assert.equal((yield* dashboard("LibraryItems", list)).items.length, 2);
      assert.deepEqual(yield* dashboard("MissingLibraryFiles", {}), []);
      yield* dashboard("TrashFromLibrary", target);
      yield* dashboard("EraseFromLibrary", target);

      yield* Effect.promise(() => fs.rm(libraryDirectory, { recursive: true }));
      yield* Effect.promise(() => fs.rename(away, libraryDirectory));
      assert.equal((yield* download(saved, "report.md")).status, 200);
      assert.equal((yield* put(upload.address, "report.md", report["report.md"]))._tag, "Saved");
      yield* libraryUpkeep.sweep;
      const items = path.join(libraryDirectory, "items");
      assert.deepEqual(
        (yield* Effect.promise(() => fs.readdir(items))).toSorted(),
        [saved.item, upload.item].toSorted(),
      );
    }),
  ),
);

test(
  "starting again with empty storage lists every lost file and forgets unfinished saves",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, save, start, put, libraryDirectory, libraryUpkeep, sql } =
        yield* librarySetup;

      const lost = yield* save(report);
      const unfinished = newItem({ "a.txt": "a", "b.txt": "b" });
      yield* put((yield* start(editor.client, unfinished)).address, "a.txt", "a");
      yield* libraryUpkeep.sweep;

      yield* Effect.promise(() => fs.rm(libraryDirectory, { recursive: true }));
      yield* Effect.promise(() => fs.mkdir(libraryDirectory));
      yield* Effect.provideService(forgetFiles, SqlClient.SqlClient, sql);

      const [missing] =
        yield* sql`select count(*)::integer as files from library_versions where missing`;

      assert.deepEqual(missing, { files: 1 });

      const upload = yield* start(editor.client, newItem(report));
      yield* libraryUpkeep.sweep;
      assert.equal((yield* put(upload.address, "report.md", report["report.md"]))._tag, "Saved");
      assert.match(yield* editor.client("MissingLibraryFiles", {}), [
        { item: lost.item, paths: ["report.md"] },
      ]);
      assert.match(yield* start(editor.client, unfinished), { waiting: ["a.txt", "b.txt"] });
    }),
  ),
);

test(
  "a file that disappears is listed as missing until it is back",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, download, libraryDirectory, libraryUpkeep } = yield* librarySetup;

      const lost = yield* save({ "a.txt": "a", "b.txt": "b" });
      const items = path.join(libraryDirectory, "items");
      const [folder] = yield* Effect.promise(() => fs.readdir(path.join(items, lost.item)));
      assert(folder);
      const file = path.join(items, lost.item, folder, "b.txt");
      yield* Effect.promise(() => fs.rm(file));
      yield* libraryUpkeep.checkFiles;
      assert.match(yield* dashboard("MissingLibraryFiles", {}), [
        { item: lost.item, version: 1, paths: ["b.txt"] },
      ]);
      assert.match(yield* dashboard("LibraryItem", { item: lost.item }), {
        versions: [{ filesMissing: true }],
        shown: { files: [{ missing: false }, { missing: true }] },
      });
      assert.equal((yield* download(lost, "b.txt")).status, 404);
      yield* Effect.promise(() => fs.writeFile(file, "b"));
      assert.deepEqual(yield* dashboard("MissingLibraryFiles", {}), []);
    }),
  ),
);
