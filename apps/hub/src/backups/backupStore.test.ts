import { DateTime, Effect, Layer } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { BackupStore } from "./backupStore.ts";

test(
  "a failed backup stays unproven after backups are turned off, until it's deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* BackupStore;
      const at = yield* DateTime.now;
      yield* store.start("failed.tar", at);
      yield* store.fail("failed.tar", "The hub couldn't read it.");
      yield* store.save(null, () => Effect.void);

      yield* store.start("good.tar", at);
      yield* store.finish("good.tar", 1);
      assert.deepEqual([...(yield* store.unproven)], ["failed.tar"]);

      yield* store.forgetUnproven("failed.tar");
      assert.equal((yield* store.unproven).size, 0);
    }).pipe(Effect.provide(BackupStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);
