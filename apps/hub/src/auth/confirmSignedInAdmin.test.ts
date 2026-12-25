import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { Headers } from "effect/http";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { confirmSignedInAdmin } from "./confirmSignedInAdmin.ts";

import type { Viewer } from "@fleetfrog/protocol/dashboard/rpcs";

const user: Viewer = {
  _tag: "SignedIn",
  userId: UserId.make(randomUUID()),
  role: "user",
  sessionHash: "pond",
};

const anyone: Viewer = { _tag: "Anyone" };

test(
  "refuses someone who became a user, and anyone who hasn't signed in",
  testEffect(() =>
    Effect.gen(function* () {
      for (const viewer of [user, anyone]) {
        const refused = yield* Effect.flip(
          confirmSignedInAdmin({ viewer: () => Effect.succeed(viewer) }, Headers.empty),
        );

        assert.equal(refused._tag, "Forbidden");
      }
    }),
  ),
);
