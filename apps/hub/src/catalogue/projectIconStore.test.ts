import { createHash } from "node:crypto";

import { Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { ProjectIconStore } from "./projectIconStore.ts";

const studio = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");
const svg = Buffer.from("<svg/>");
const svgId = createHash("sha256").update(svg).digest("hex");
const other = createHash("sha256").update("<svg>other</svg>").digest("hex");
const page = Buffer.from("<html></html>");
const pageId = createHash("sha256").update(page).digest("hex");

const TestStore = ProjectIconStore.layer.pipe(Layer.provideMerge(TestDatabase));

const pairStudio = SqlClient.SqlClient.use(
  (sql) =>
    sql`insert into machines ${sql.insert({
      id: studio,
      token_hash: "hash",
      info_json: "{}",
      discovery_roots_json: "[]",
      paired_at: "2026-09-26T00:00:00.000Z",
    })}`,
);

test(
  "serves only icons whose bytes match their hash and whose type is an image",
  testEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectIconStore;

      yield* pairStudio;
      yield* store.replace({
        machineId: studio,
        icons: [
          { id: svgId, mediaType: "image/svg+xml", base64: svg.toString("base64") },
          { id: other, mediaType: "image/svg+xml", base64: svg.toString("base64") },
          { id: pageId, mediaType: "text/html", base64: page.toString("base64") },
        ],
      });

      const found = yield* store.find(svgId);

      assert.deepEqual(
        Option.map(found, ({ mediaType, data }) => [mediaType, Buffer.from(data).toString()]),
        Option.some(["image/svg+xml", "<svg/>"]),
      );
      assert.equal(Option.isNone(yield* store.find(other)), true);
      assert.equal(Option.isNone(yield* store.find(pageId)), true);
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "stops serving a removed machine's icons",
  testEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectIconStore;
      const sql = yield* SqlClient.SqlClient;

      yield* pairStudio;
      yield* store.replace({
        machineId: studio,
        icons: [{ id: svgId, mediaType: "image/svg+xml", base64: svg.toString("base64") }],
      });
      yield* sql`delete from machines where id = ${studio}`;

      assert.equal(Option.isNone(yield* store.find(svgId)), true);
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "serves only the later icon report when replacements overlap",
  testEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectIconStore;
      yield* pairStudio;
      yield* overlapWrites(
        store.replace({
          machineId: studio,
          icons: [{ id: svgId, mediaType: "image/svg+xml", base64: svg.toString("base64") }],
        }),
        store.replace({
          machineId: studio,
          icons: [
            {
              id: other,
              mediaType: "image/svg+xml",
              base64: Buffer.from("<svg>other</svg>").toString("base64"),
            },
          ],
        }),
      );
      assert(Option.isNone(yield* store.find(svgId)));
      assert(Option.isSome(yield* store.find(other)));
    }).pipe(Effect.provide(TestStore)),
  ),
);
