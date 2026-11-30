import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkPassword, hashPassword } from "./passwords.ts";

test(
  "accepts only the password that was hashed",
  { timeout: 30_000 },
  testEffect(() =>
    Effect.gen(function* () {
      const hash = yield* hashPassword("correct horse");

      assert.notContains(hash, "correct horse");
      assert.equal(yield* checkPassword({ password: "correct horse", hash }), true);
      assert.equal(yield* checkPassword({ password: "correct hors", hash }), false);
      assert.equal(yield* checkPassword({ password: "correct horse", hash: null }), false);
    }),
  ),
);
