import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { openDownload } from "./libraryDownloads.ts";
import { librarySetup } from "./testLibrary.ts";

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);

test(
  "a client can read any text a page at a time and see real images, but nothing else",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, save } = yield* librarySetup;
      const long = `a${"🐸".repeat(20_000)}`;

      const saved = yield* save({
        "photo.png": png,
        "pretend.png": "<script>alert(1)</script>",
        "print.gcode": long,
        "empty.txt": "",
        "manual.pdf": "%PDF-1.7",
        "clip.mp4": Uint8Array.of(0, 1, 2, 3),
        "scan.stl": new Uint8Array(40_000).fill(0x80),
      });

      const read = (path: string, offset?: number) =>
        reader.client("ReadLibraryFile", {
          item: saved.item,
          version: 1,
          path,
          ...(offset !== undefined && { offset }),
        });

      const pages = [];
      let next: number | null = 0;

      while (next !== null) {
        const page: Effect.Success<ReturnType<typeof read>> = yield* read("print.gcode", next);
        assert(page?._tag === "Text");
        pages.push(page.text);
        next = page.next;
      }

      assert.equal(pages.length, 3);
      assert.equal(pages.join(""), long);
      assert.deepEqual(yield* read("photo.png"), {
        _tag: "Image",
        mediaType: "image/png",
        data: png,
      });
      assert.deepEqual(yield* read("empty.txt"), { _tag: "Text", text: "", next: null });

      for (const path of ["pretend.png", "manual.pdf", "clip.mp4", "scan.stl"]) {
        assert.equal(yield* read(path), null);
      }

      assert.equal(yield* read("print.gcode", 2), null);
      assert.equal((yield* Effect.flip(read("other.txt")))._tag, "LibraryFileMissing");
    }),
  ),
);

test(
  "a download address opens one version, and stops working with its client or when it expires",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, grant, owner, project, dashboard, save, request, sql } =
        yield* librarySetup;

      const page = { "site/index.html": "<script>alert(1)</script>" };
      const to = { _tag: "New", title: "Lid site", project } as const;
      const { item } = yield* save(page, { to });
      yield* save(
        { "site/index.html": "Second" },
        { to: { _tag: "Version", item, expectedVersion: 1 } },
      );
      const other = yield* save(page);
      const first = { item, version: 1 };

      const limited = yield* grant(owner, {
        _tag: "IssueReader",
        id: crypto.randomUUID(),
        label: "Selected",
        projects: [project],
      });

      const { address, expiresAt } = yield* limited.client("DownloadFromLibrary", first);
      const get = (from: string) => request(`${from}/site/index.html`);
      const response = yield* get(address);
      assert.equal(response.status, 200);
      assert.equal(yield* Effect.promise(() => response.text()), page["site/index.html"]);
      assert.match(response.headers.get("content-disposition") ?? "", /^attachment/u);
      assert.match(response.headers.get("content-security-policy") ?? "", /sandbox/u);

      const hidden = { item: other.item, version: 1 };
      assert.equal(
        (yield* Effect.flip(limited.client("DownloadFromLibrary", hidden)))._tag,
        "LibraryVersionMissing",
      );
      assert.equal((yield* Effect.flip(dashboard("DownloadFromLibrary", first)))._tag, "Denied");

      const parts = address.split("/").slice(2);
      const [, version = "", client = "", expires = "", signature = ""] = parts;
      const later = String(Number(expires) + 60_000);

      for (const altered of [
        [other.item, version, client, expires, signature],
        [item, "2", client, expires, signature],
        [item, version, editor.id, expires, signature],
        [item, version, client, later, signature],
        [item, version, client, expires, "wrong"],
      ]) {
        assert.equal((yield* get(`/library-downloads/${altered.join("/")}`)).status, 404);
      }

      const openAtExpiry = (offsetMinutes: number) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe(expiresAt)) + offsetMinutes * 60_000,
          );

          return yield* openDownload({ item, version, grant: client, expires, signature });
        }).pipe(Effect.provide(TestClock.layer()), Effect.provideService(SqlClient.SqlClient, sql));

      assert(yield* openAtExpiry(-1));
      assert.equal(yield* openAtExpiry(0), null);

      yield* dashboard("TrashFromLibrary", first);
      assert.equal((yield* get(address)).status, 404);
      yield* dashboard("RestoreToLibrary", first);
      assert.equal((yield* get(address)).status, 200);

      const { address: another } = yield* reader.client("DownloadFromLibrary", first);
      yield* sql`delete from project_grants where id<>${editor.id} and id<>${reader.id}`;
      assert.equal((yield* get(address)).status, 404);
      assert.equal((yield* get(another)).status, 200);
    }),
  ),
);
