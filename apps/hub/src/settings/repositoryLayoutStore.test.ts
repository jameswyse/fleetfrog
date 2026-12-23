import { Effect, Layer, Result } from "effect";
import { assert, describe, test } from "ubqtest";

import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { defaultRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { RepositoryLayoutStore } from "./repositoryLayoutStore.ts";

const shop = RepositoryKey.make("remote:github.com/acme/shop");

const Fresh = RepositoryLayoutStore.layer.pipe(Layer.provideMerge(TestDatabase));
describe("RepositoryLayoutStore", () => {
  test(
    "accepts just one of two concurrent saves of the same revision",
    testEffect(() =>
      Effect.gen(function* () {
        const layouts = yield* RepositoryLayoutStore;
        const revision = yield* layouts.save(null, defaultRepositoryLayout, 0);

        const results = yield* overlapWrites(
          Effect.result(
            layouts.save(null, { ...defaultRepositoryLayout, pinned: [shop] }, revision),
          ),
          Effect.result(layouts.save(null, defaultRepositoryLayout, revision)),
        );

        assert.equal(results.filter(Result.isSuccess).length, 1);
        const conflict = results.find(Result.isFailure);
        assert(conflict?.failure._tag === "RepositoryLayoutChanged");
        assert.deepEqual(conflict.failure.current, yield* layouts.get(null));
      }).pipe(Effect.provide(Fresh)),
    ),
  );
  test(
    "refuses a save based on an older revision and returns the current layout",
    testEffect(() =>
      Effect.gen(function* () {
        const layouts = yield* RepositoryLayoutStore;
        const pinned = { ...defaultRepositoryLayout, pinned: [shop] };

        assert.equal(yield* layouts.save(null, pinned, 0), 1);

        const conflict = yield* layouts.save(null, defaultRepositoryLayout, 0).pipe(Effect.flip);

        assert(conflict._tag === "RepositoryLayoutChanged");
        assert.deepEqual(conflict.current, { layout: pinned, revision: 1 });
        assert.deepEqual(yield* layouts.get(null), { layout: pinned, revision: 1 });
      }).pipe(Effect.provide(Fresh)),
    ),
  );
});
