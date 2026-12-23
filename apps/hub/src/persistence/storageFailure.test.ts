import { Cause, Effect, Exit, Schema } from "effect";
import { SqlError } from "effect/sql";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { rpcStorage } from "./storageFailure.ts";

test(
  "a failed rollback stays fatal without exposing the failed statement to RPC clients",
  testEffect(() =>
    Effect.gen(function* () {
      const failure = (message: string) =>
        new SqlError.SqlError({
          reason: new SqlError.ConnectionError({ message, cause: new Error(message) }),
        });

      const result = yield* Effect.fail(failure("private-statement")).pipe(
        Effect.ensuring(Effect.die(failure("private-rollback"))),
        rpcStorage,
        Effect.exit,
      );

      assert(Exit.isFailure(result));
      assert(Cause.hasDies(result.cause));
      const defect = yield* Schema.encodeEffect(Schema.Defect())(Cause.squash(result.cause));
      assert(!JSON.stringify(defect).includes("private-"));
    }),
  ),
);
