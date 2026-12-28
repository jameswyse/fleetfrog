import { randomUUID } from "node:crypto";

import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { oidcCallbacks } from "../../auth/oidcCallbacks.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const key = randomUUID();

const upgrade = upgradedTestDatabase(
  "0138_oidcCallbacks",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into settings(id, approval_revision_key) values(1,${key})
      on conflict (id) do update set approval_revision_key = excluded.approval_revision_key`;
  }),
);

test(
  "an upgraded hub records each callback once and limits completions per provider account",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { claim } = yield* oidcCallbacks;
      assert.deepEqual(
        yield* sql`select approval_revision_key = ${key} as kept from settings where id=1`,
        [{ kept: true }],
      );
      const expiry = (yield* Clock.currentTimeMillis) + 60_000;
      const person = { issuer: "https://example.test", subject: "first" };
      assert.equal(yield* claim("example", expiry, person), "Claimed");
      assert.equal(yield* claim("example", expiry, person), "Expired");
      yield* sql`insert into oidc_callbacks(state_hash, account_hash, expires_at)
        select i::text, account_hash, expires_at from oidc_callbacks cross join generate_series(1,63) as i`;
      assert.equal(yield* claim("full", expiry, person), "Limited");
      assert.equal(yield* claim("another", expiry, { ...person, subject: "second" }), "Claimed");
      assert.equal(
        yield* claim("other-provider", expiry, { ...person, issuer: "https://other.example.test" }),
        "Claimed",
      );
      assert.equal((yield* sql`select 1 from oidc_callbacks`).length, 66);
    }).pipe(Effect.provide(upgrade)),
  ),
);
