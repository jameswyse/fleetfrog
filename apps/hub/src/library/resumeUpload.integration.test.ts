import { randomUUID } from "node:crypto";

import { Effect } from "effect";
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
  "a pending file has one writer and a lower limit applies before the next byte",
  liveEffect(() =>
    Effect.gen(function* () {
      const { start, editor, request, beginPut, librarySettings } = yield* librarySetup;
      const { address } = yield* start(editor.client, input());
      const url = `${address}/${path}`;
      const pending = yield* beginPut(address, path, "partial");
      const retry = () => request(url, { method: "PUT", body: "later" });
      assert.equal((yield* retry()).status, 422);
      assert.equal((yield* pending.finish)._tag, "LibraryUploadDamaged");
      const check = () => request(url, { method: "HEAD" });
      assert.equal((yield* check()).headers.get("upload-offset"), "7");
      yield* librarySettings.update({ maximumFileBytes: 1_000_000 });
      assert.equal((yield* retry()).status, 413);
      assert.equal((yield* check()).headers.get("upload-offset"), "7");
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
