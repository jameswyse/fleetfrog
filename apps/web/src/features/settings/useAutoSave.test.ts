import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { save } from "./useAutoSave.ts";

test(
  "an unconfirmed change does not tell people it was not saved",
  testEffect(() =>
    Effect.gen(function* () {
      const failure = new HubRequestUnconfirmed();
      const result = yield* save(Effect.fail(failure));
      assert.deepEqual(result, { _tag: "Failed", message: failure.message });
    }),
  ),
);
