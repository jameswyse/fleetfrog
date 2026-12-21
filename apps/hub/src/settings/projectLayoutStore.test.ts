import { Effect, Layer, Result } from "effect";
import { assert, describe, test } from "ubqtest";

import { defaultProjectLayout } from "@fleetfrog/protocol/domain/projectLayout";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { ProjectLayoutStore } from "./projectLayoutStore.ts";

const shop = RepositoryKey.make("remote:github.com/acme/shop");

const Fresh = ProjectLayoutStore.layer.pipe(Layer.provideMerge(TestDatabase));
describe("ProjectLayoutStore", () => {
  test(
    "accepts just one of two concurrent saves of the same revision",
    testEffect(() =>
      Effect.gen(function* () {
        const layouts = yield* ProjectLayoutStore;
        const revision = yield* layouts.save(null, defaultProjectLayout, 0);

        const results = yield* overlapWrites(
          Effect.result(layouts.save(null, { ...defaultProjectLayout, pinned: [shop] }, revision)),
          Effect.result(layouts.save(null, defaultProjectLayout, revision)),
        );

        assert.equal(results.filter(Result.isSuccess).length, 1);
        const conflict = results.find(Result.isFailure);
        assert(conflict?.failure._tag === "ProjectLayoutChanged");
        assert.deepEqual(conflict.failure.current, yield* layouts.get(null));
      }).pipe(Effect.provide(Fresh)),
    ),
  );
  test(
    "refuses a save based on an older revision and returns the current layout",
    testEffect(() =>
      Effect.gen(function* () {
        const layouts = yield* ProjectLayoutStore;
        const pinned = { ...defaultProjectLayout, pinned: [shop] };

        assert.equal(yield* layouts.save(null, pinned, 0), 1);

        const conflict = yield* layouts.save(null, defaultProjectLayout, 0).pipe(Effect.flip);

        assert(conflict._tag === "ProjectLayoutChanged");
        assert.deepEqual(conflict.current, { layout: pinned, revision: 1 });
        assert.deepEqual(yield* layouts.get(null), { layout: pinned, revision: 1 });
      }).pipe(Effect.provide(Fresh)),
    ),
  );
});
