import { randomBytes, randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { mobileAccount, mobileSessionHash } from "./mobileSessions.ts";

const signIn = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const owner = randomUUID();
  const secret = randomBytes(32).toString("base64url");
  const origin = "https://pond.example";
  const hash = mobileSessionHash(origin, secret);
  const created = "2026-01-01T12:00:00.000Z";
  const expires = "2026-01-31T12:00:00.000Z";
  yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'kit@example.test','Kit','user',${created})`;
  yield* sql`insert into dashboard_sessions(token_hash,user_id,created_at,expires_at,device_id,device_label)
    values (${hash},${owner},${created},${expires},gen_random_uuid(),'Phone')`;

  const read = mobileAccount.pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(
        new Request(origin + "/mobile/v1/fleet", {
          headers: {
            host: "pond.example",
            "x-forwarded-proto": "https",
            authorization: "Bearer " + secret,
          },
        }),
      ),
    ),
  );

  return { read, hash, expires };
});

test(
  "an existing mobile sign-in renews once per UTC day even with concurrent reads",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { read, hash, expires } = yield* signIn;
      yield* TestClock.setTime(Date.parse(expires) - 1);
      const row = sql`select expires_at, xmin::text as revision from dashboard_sessions where token_hash=${hash}`;
      const accounts = yield* Effect.all([read, read], { concurrency: 2 });
      assert(accounts.every((account) => account?.expiresAt === "2026-03-02T23:59:59.999Z"));
      const [renewed] = yield* row;
      assert(renewed);
      assert.equal(renewed.expires_at, "2026-03-02T23:59:59.999Z");

      yield* TestClock.setTime(Date.parse("2026-01-31T23:59:59.999Z"));
      assert(yield* read);
      assert.deepEqual(yield* row, [renewed]);

      yield* TestClock.setTime(Date.parse("2026-02-01T00:00:00.000Z"));
      assert(yield* read);
      assert.equal((yield* row)[0]?.expires_at, "2026-03-03T23:59:59.999Z");
    }).pipe(Effect.provide(Layer.merge(TestDatabase, TestClock.layer()))),
  ),
);

test(
  "a mobile sign-in cannot renew at expiry",
  liveEffect(() =>
    Effect.gen(function* () {
      const { read, expires } = yield* signIn;
      yield* TestClock.setTime(Date.parse(expires));
      assert.equal(yield* read, null);
    }).pipe(Effect.provide(Layer.merge(TestDatabase, TestClock.layer()))),
  ),
);

test(
  "a disconnect wins over a concurrent mobile renewal",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { read, hash, expires } = yield* signIn;
      yield* TestClock.setTime(Date.parse(expires) - 1);

      const [, account] = yield* overlapWrites(
        sql`delete from dashboard_sessions where token_hash=${hash}`,
        read,
      );

      assert.equal(account, null);
      assert.equal(yield* read, null);
    }).pipe(Effect.provide(Layer.merge(TestDatabase, TestClock.layer()))),
  ),
);

test(
  "a mobile sign-in that expires while renewal waits for a lock stays expired",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { read, hash, expires } = yield* signIn;
      yield* TestClock.setTime(Date.parse(expires) - 1);

      const [, account] = yield* overlapWrites(
        sql`select 1 from dashboard_sessions where token_hash=${hash} for update`,
        read,
        TestClock.setTime(Date.parse(expires)),
      );

      assert.equal(account, null);
      assert.equal(yield* read, null);
    }).pipe(Effect.provide(Layer.merge(TestDatabase, TestClock.layer()))),
  ),
);
