import { randomUUID } from "node:crypto";

import { Effect, Layer, SubscriptionRef } from "effect";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { GithubStore, type GithubSettings } from "../../github/githubStore.ts";
import { testHubConfig } from "../../testHubConfig.ts";
import { openRepository } from "./githubArchive.ts";

const noTokens = Layer.unwrap(
  Effect.map(SubscriptionRef.make<GithubSettings | null>(null), (connection) =>
    Layer.mock(GithubStore)({ connection }),
  ),
);

test(
  "the demo doesn't read from GitHub",
  testEffect(() =>
    Effect.gen(function* () {
      const importer = { owner: UserId.make(randomUUID()), role: "admin" as const };
      const refusal = yield* Effect.flip(openRepository(importer, "orchard/tools"));

      assert.equal(refusal.reason, "The demo can’t read from GitHub.");
    }).pipe(Effect.provide(Layer.merge(testHubConfig({ demo: true }), noTokens))),
  ),
);
