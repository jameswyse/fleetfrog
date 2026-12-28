import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";

import { Effect, Schedule } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { describe, librarySetup, sha256 } from "./testLibrary.ts";

const path = "large.bin";
const size = 8 * 1024 * 1024;
const contents = new Uint8Array(size).fill(23);
const offset = size / 2;

const input = () => ({
  save: randomUUID(),
  to: { _tag: "New", title: "A recording", project: null } as const,
  files: describe({ [path]: contents }),
});

test(
  "a resumed save keeps the prefix, rotates its upload address and verifies the entire file",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, editor, request, download } = yield* librarySetup;
      const save = input();
      const first = yield* start(editor.client, save);
      const probe = (address: string) => request(`${address}/${path}`, { method: "HEAD" });

      const send = (address: string, from: number, body: Uint8Array<ArrayBuffer>) =>
        request(`${address}/${path}`, {
          method: "PUT",
          headers: { "Upload-Offset": String(from) },
          body,
        });

      assert.equal((yield* probe(first.address)).headers.get("upload-offset"), "0");
      assert.equal((yield* send(first.address, 0, contents.slice(0, offset))).status, 422);
      const resumed = yield* start(editor.client, save);
      const closed = yield* probe(first.address);
      assert.equal(closed.status, 404);
      assert.equal(closed.headers.get("upload-offset"), null);
      assert.equal((yield* probe(resumed.address)).headers.get("upload-offset"), String(offset));
      const tail = contents.slice(offset);
      assert.equal((yield* send(resumed.address, offset - 1, tail)).status, 412);
      assert.equal((yield* send(resumed.address, offset, tail)).status, 200);
      const response = yield* download({ item: first.item, version: 1 }, path);
      assert.equal(
        sha256(new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))),
        sha256(contents),
      );
    }),
  ),
);

test(
  "a changed prefix or overflowing request cannot publish a file and a whole PUT restarts it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, editor, request, put } = yield* librarySetup;
      const { address } = yield* start(editor.client, input());
      const url = `${address}/${path}`;
      const prefix = contents.slice(0, offset).fill(16);

      const begin = () =>
        request(url, { method: "PUT", body: prefix, headers: { "Upload-Offset": "0" } });

      const headers = { "Upload-Offset": String(offset) };
      yield* begin();
      assert.equal(
        (yield* request(url, { method: "PUT", headers, body: contents.slice(offset) })).status,
        412,
      );
      yield* begin();
      assert.equal((yield* request(url, { method: "PUT", headers, body: contents })).status, 412);
      assert.equal((yield* put(address, path, contents))._tag, "Saved");
    }),
  ),
);

test(
  "a retry takes over a stalled upload without losing the prefix, including for older clients",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, editor, request, beginPut, put, libraryDirectory } = yield* librarySetup;

      for (const resume of [true, false]) {
        const { address } = yield* start(editor.client, input());
        const url = `${address}/${path}`;
        yield* beginPut(address, path, String.fromCharCode(23));
        const incoming = join(libraryDirectory, "incoming");
        yield* Effect.promise(async () => {
          const [draft] = await fs.readdir(incoming);

          return draft && (await fs.stat(join(incoming, draft))).size;
        }).pipe(
          Effect.repeat({ schedule: Schedule.spaced("10 millis"), until: (held) => held === 1 }),
        );

        if (resume) {
          assert.equal((yield* request(url, { method: "HEAD" })).headers.get("upload-offset"), "1");
          assert.equal(
            (yield* request(url, {
              method: "PUT",
              headers: { "Upload-Offset": "1" },
              body: contents.slice(1),
            })).status,
            200,
          );
        } else {
          assert.equal((yield* put(address, path, contents))._tag, "Saved");
        }
      }
    }),
  ),
);

test(
  "a dashboard retry must prove the bytes on disk match the chosen file",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, dashboard, request, download } = yield* librarySetup;

      for (const proof of [
        undefined,
        sha256(contents.slice(0, offset).fill(10)),
        sha256(contents.slice(0, offset)),
      ]) {
        const { address, item } = yield* start(dashboard, { ...input(), files: [{ path, size }] });
        const url = `${address}/${path}`;
        yield* request(url, { method: "PUT", body: contents.slice(0, offset) });

        const reply = yield* request(url, {
          method: "PUT",
          headers: {
            "Upload-Offset": String(offset),
            ...(proof && { "Upload-Prefix-SHA256": proof }),
          },
          body: contents.slice(offset),
        });

        if (proof === sha256(contents.slice(0, offset))) {
          assert.equal(reply.status, 200);
          const response = yield* download({ item, version: 1 }, path);
          assert.equal(
            sha256(new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))),
            sha256(contents),
          );
        } else {
          assert.equal(reply.status, 412);
          assert.equal((yield* request(url, { method: "HEAD" })).headers.get("upload-offset"), "0");
        }
      }
    }),
  ),
);

test(
  "cancelling, expiring or failing the checksum frees the partial file",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, editor, request, libraryUpkeep, libraryDirectory, sql } = yield* librarySetup;

      for (const reason of ["cancel", "expire", "checksum"]) {
        const save = input();
        const { address } = yield* start(editor.client, save);
        const url = `${address}/${path}`;
        yield* request(url, { method: "PUT", body: contents.slice(0, offset) });

        if (reason === "cancel") {
          yield* editor.client("CancelLibrarySave", { save: save.save });
        } else if (reason === "expire") {
          yield* sql`update library_versions set expires_at=clock_timestamp()-interval '1 minute' where save_id=${save.save}`;
        } else {
          assert.equal(
            (yield* request(url, {
              method: "PUT",
              headers: { "Upload-Offset": String(offset) },
              body: new Uint8Array(size - offset),
            })).status,
            412,
          );
        }

        yield* libraryUpkeep.sweep;
        assert.deepEqual(
          yield* Effect.promise(() => fs.readdir(join(libraryDirectory, "incoming"))),
          [],
        );
      }
    }),
  ),
);

test(
  "restarting a full but unpublished file keeps the new offset if the connection drops again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, editor, request, libraryDirectory } = yield* librarySetup;
      const { address } = yield* start(editor.client, input());
      const url = `${address}/${path}`;
      const restart = () => request(url, { method: "PUT", body: contents.slice(0, offset) });
      yield* restart();
      const incoming = join(libraryDirectory, "incoming");
      const [draft] = yield* Effect.promise(() => fs.readdir(incoming));
      assert(draft);
      yield* Effect.promise(() => fs.appendFile(join(incoming, draft), contents.slice(offset)));
      const check = () => request(url, { method: "HEAD" });
      assert.equal((yield* check()).headers.get("upload-offset"), "0");
      yield* restart();
      assert.equal((yield* check()).headers.get("upload-offset"), String(offset));

      const reply = yield* request(url, {
        method: "PUT",
        body: contents.slice(offset),
        headers: { "Upload-Offset": String(offset) },
      });

      assert.equal(reply.status, 200);
    }),
  ),
);

test(
  "expired and revoked upload addresses disclose neither the offset nor resume support",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, editor, request, sql } = yield* librarySetup;
      const expired = yield* start(editor.client, input());
      const revoked = yield* start(editor.client, input());
      yield* sql`update library_versions set expires_at=clock_timestamp()-interval '1 minute' where save_id=${expired.save}`;

      const probe = Effect.fnUntraced(function* (address: string) {
        const reply = yield* request(`${address}/${path}`, { method: "HEAD" });
        assert.equal(reply.status, 404);
        assert.equal(reply.headers.get("upload-offset"), null);
      });

      yield* probe(expired.address);
      yield* sql`delete from project_grants where id=${editor.id}`;
      yield* probe(revoked.address);
    }),
  ),
);
