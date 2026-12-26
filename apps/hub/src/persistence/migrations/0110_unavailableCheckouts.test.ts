import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { CheckoutStore } from "../../catalogue/checkoutStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make(randomUUID());
const path = "/work/shop";
const scannedAt = "2026-01-01T00:00:00.000Z";

const upgrade = upgradedTestDatabase(
  "0110_unavailableCheckouts",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
      values (${machineId},'hash','{}','[]',${scannedAt})`;

    const before = {
      path,
      identity: { _tag: "Remote", host: "example.test", path: "orchard/shop" },
      originUrl: null,
      directoryName: "shop",
      worktree: { _tag: "Main" },
      placement: { _tag: "Repositories" },
      status: { _tag: "Failed", message: "Not read" },
      github: null,
      scannedAt,
    };

    yield* sql`insert into checkouts(machine_id,path,checkout_json) values
      (${machineId},${path},${JSON.stringify(before)})`;
  }),
);

test(
  "an older checkout stays available until a report marks its last reading unavailable",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* CheckoutStore;
      const read = Effect.map(store.onMachine(machineId), (copies) => copies.get(path));
      const existing = yield* read;
      assert(existing);
      assert.equal(existing.unavailable, undefined);
      assert.equal(DateTime.formatIso(existing.scannedAt), scannedAt);

      const away = store.apply({
        machineId,
        changed: [],
        removedPaths: [],
        unavailablePaths: [path],
      });

      yield* away;
      assert.deepEqual(yield* read, { ...existing, unavailable: true });
      const forget = store.forget({ machineId, path, scannedAt: existing.scannedAt });
      yield* store.apply({ machineId, changed: [existing], removedPaths: [] });
      yield* forget;
      assert.deepEqual(yield* read, existing);
      yield* away;
      yield* forget;
      yield* away;
      assert.equal(yield* read, undefined);
    }).pipe(Effect.provide(CheckoutStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
