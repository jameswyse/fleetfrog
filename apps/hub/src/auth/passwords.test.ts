import { Cause, Effect, Exit } from "effect";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkPassword, hashPassword, PasswordCost } from "./passwords.ts";

const cheaply = Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 });

test(
  "uses the production cost unless a cost is provided",
  testEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* PasswordCost, { N: 32768, r: 8, p: 3 });
    }),
  ),
);

test(
  "stores the cost with a hash that doesn't contain the password",
  testEffect(() =>
    Effect.gen(function* () {
      const hash = yield* hashPassword("correct horse");

      assert.match(hash, /^scrypt\$1024\$8\$1\$/);
      assert.notContains(hash, "correct horse");
    }).pipe(cheaply),
  ),
);

test(
  "accepts the password that was hashed",
  testEffect(() =>
    Effect.gen(function* () {
      const hash = yield* hashPassword("correct horse");

      assert.equal(yield* checkPassword({ password: "correct horse", hash }), true);
    }).pipe(cheaply),
  ),
);

test(
  "refuses a password that differs from the one hashed",
  testEffect(() =>
    Effect.gen(function* () {
      const hash = yield* hashPassword("correct horse");

      assert.equal(yield* checkPassword({ password: "correct hors", hash }), false);
    }).pipe(cheaply),
  ),
);

test(
  "accepts a password hashed at another cost",
  testEffect(() =>
    Effect.gen(function* () {
      const hash = yield* hashPassword("correct horse").pipe(cheaply);

      assert.equal(
        yield* checkPassword({ password: "correct horse", hash }).pipe(
          Effect.provideService(PasswordCost, { N: 2 ** 11, r: 8, p: 1 }),
        ),
        true,
      );
    }),
  ),
);

test(
  "refuses every password for an account without one",
  testEffect(() =>
    Effect.gen(function* () {
      assert.equal(yield* checkPassword({ password: "", hash: null }), false);
      assert.equal(yield* checkPassword({ password: "correct horse", hash: null }), false);
    }).pipe(cheaply),
  ),
);

test(
  "spends a derive at the configured cost for an account without a password",
  testEffect(() =>
    Effect.gen(function* () {
      const exit = yield* checkPassword({ password: "correct horse", hash: null }).pipe(
        Effect.provideService(PasswordCost, { N: 3, r: 8, p: 1 }),
        Effect.exit,
      );

      assert(Exit.isFailure(exit));
      assert.match(String(Cause.squash(exit.cause)), /Invalid scrypt params/);
    }),
  ),
);
