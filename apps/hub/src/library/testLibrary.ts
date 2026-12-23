import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { join } from "node:path";

import { Effect, Fiber, Schedule, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert } from "ubqtest";

import { makeClient, type Client } from "@fleetfrog/protocol/dashboard/clientApi";
import {
  libraryFileAddress,
  LibrarySaveProgress,
  LibraryUploadError,
  type LibrarySave,
} from "@fleetfrog/protocol/library/libraryItem";

import { setup } from "../history/testHistory.ts";

const decodeReply = Schema.decodeUnknownEffect(
  Schema.Union([LibrarySaveProgress, LibraryUploadError]),
);

export const sha256 = (content: string | Uint8Array) =>
  createHash("sha256").update(content).digest("hex");

export type Contents = Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>;

export function describe(contents: Contents) {
  const [first, ...rest] = Object.entries(contents).map(([path, content]) => ({
    path,
    size: Buffer.byteLength(content),
    sha256: sha256(content),
  }));

  assert(first);

  return [first, ...rest] as const;
}

export const newest = { by: "saved", descending: true } as const;

export const librarySetup = Effect.gen(function* () {
  const hub = yield* setup;
  const { url, owner, database } = hub;
  const dashboard = yield* makeClient({ url, headers: { cookie: owner } });
  const incoming = join(hub.libraryDirectory, "incoming");
  const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));

  const request = (path: string, init: RequestInit = {}) =>
    Effect.promise((signal) => fetch(url + path, { signal, ...init }));

  const put = Effect.fnUntraced(function* (
    address: string,
    path: string,
    body: string | Uint8Array<ArrayBuffer>,
  ) {
    const response = yield* request(
      `${address}/${path.split("/").map(encodeURIComponent).join("/")}`,
      {
        method: "PUT",
        body,
      },
    );

    return yield* decodeReply(yield* Effect.promise(() => response.json()));
  });

  const beginPut = Effect.fnUntraced(function* (address: string, path: string, body: string) {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const contents = Buffer.from(body);

    const response = yield* request(`${address}/${encodeURIComponent(path)}`, {
      method: "PUT",
      body: readable,
      duplex: "half",
    }).pipe(Effect.forkChild({ startImmediately: true }));

    yield* Effect.promise(() => writer.write(contents.subarray(0, 1)));

    yield* Effect.promise(() => fs.readdir(incoming)).pipe(
      Effect.repeat({ schedule: Schedule.spaced("10 millis"), until: (files) => files.length > 0 }),
    );

    const finish = Effect.gen(function* () {
      yield* Effect.promise(() => writer.write(contents.subarray(1)));
      yield* Effect.promise(() => writer.close());
      const reply = yield* Fiber.join(response);

      return yield* decodeReply(yield* Effect.promise(() => reply.json()));
    });

    return { finish };
  });

  const start = Effect.fnUntraced(function* (client: Client, input: LibrarySave) {
    const progress = yield* client("StartLibrarySave", input);
    assert(progress._tag === "Uploading");

    return progress;
  });

  const save = Effect.fnUntraced(function* (
    contents: Contents,
    {
      client = hub.editor.client,
      to = { _tag: "New", title: "Lid drawing", project: null },
      kind,
    }: { client?: Client; to?: LibrarySave["to"]; kind?: LibrarySave["kind"] } = {},
  ) {
    const progress = yield* start(client, {
      save: randomUUID(),
      to,
      files: describe(contents),
      ...(kind && { kind }),
    });

    let reply: Effect.Success<ReturnType<typeof put>> = progress;

    for (const [path, content] of Object.entries(contents)) {
      reply = yield* put(progress.address, path, content);
    }

    assert(reply._tag === "Saved");

    return reply;
  });

  const download = (
    { item, version }: { item: string; version: number },
    path: string,
    { headers = { cookie: owner }, ...init }: RequestInit = {},
    query = "",
  ) => request(libraryFileAddress(item, version, path) + query, { headers, ...init });

  const runScript = Effect.fnUntraced(function* (name: string) {
    const script = join(import.meta.dirname, "../../sql", name);
    const lines = (yield* Effect.promise(() => fs.readFile(script, "utf8"))).trim().split("\n");
    assert.deepEqual([lines.at(0), lines.at(-1)], ["begin;", "commit;"]);
    yield* sql.withTransaction(Effect.forEach(lines.slice(1, -1), (line) => sql.unsafe(line)));
  });

  return { ...hub, dashboard, sql, request, put, beginPut, start, save, download, runScript };
});
