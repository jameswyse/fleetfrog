import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkPassword, hashPassword } from "./passwords.ts";

test(
  "accepts the password that was hashed",
  testEffect(() =>
    Effect.gen(function* () {
      const hash = yield* hashPassword("correct horse");

      assert.notContains(hash, "correct horse");
      assert.equal(yield* checkPassword({ password: "correct horse", hash }), true);
    }),
  ),
);

test(
  "refuses a password that differs from the one hashed",
  testEffect(() =>
    Effect.gen(function* () {
      const hash = yield* hashPassword("correct horse");

      assert.equal(yield* checkPassword({ password: "correct hors", hash }), false);
    }),
  ),
);

test(
  "refuses every password for an account without one",
  testEffect(() =>
    Effect.gen(function* () {
      assert.equal(yield* checkPassword({ password: "placeholder", hash: null }), false);
    }),
  ),
);
