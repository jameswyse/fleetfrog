import { Data, Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect, testEffect } from "./effectTest.ts";

class Gone extends Data.TaggedClass("Gone")<{ readonly path: string }> {}

test("reports a failure that isn't an Error with its tag and fields", async ({ signal }) => {
  const thrown = await assert.rejects(
    testEffect(() => Effect.fail(new Gone({ path: "/srv/shop" })))({ signal }),
    /_tag\W+Gone/,
  );

  assert.match(String(thrown), /path\W+\/srv\/shop/);
});

test("fails with the Error an effect fails with, so its message and stack survive", async ({
  signal,
}) => {
  const error = new Error("the hub refused the pairing");

  const thrown = await assert.rejects(
    liveEffect(() => Effect.fail(error))({ signal }),
    /refused the pairing/,
  );

  assert.equal(thrown, error);
});

test("closes the test's scope when the run is aborted", async () => {
  const controller = new AbortController();
  let closed = false;

  const running = liveEffect(() =>
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed = true;
        }),
      );

      controller.abort();

      return yield* Effect.never;
    }),
  )({ signal: controller.signal });

  await assert.rejects(running, /interrupt/i);
  assert(closed);
});
