import { randomUUID } from "node:crypto";

import { Effect, Layer, SubscriptionRef } from "effect";
import { packTar } from "modern-tar";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { GithubStore, type GithubSettings } from "../../github/githubStore.ts";
import { testHubConfig } from "../../testHubConfig.ts";
import { openRepository, readTar } from "./githubArchive.ts";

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

for (const chunk of [300, 700, 1000, 7777]) {
  test(`every file is read when the archive arrives ${chunk} bytes at a time`, async () => {
    const sizes = Array.from({ length: 40 }, (_, index) => (index * 211) % 1500);

    const archive = await packTar(
      sizes.map((size, index) => ({
        header: { name: `top/notes/${index}.md`, size },
        body: "x".repeat(size),
      })),
    );

    let sent = 0;

    const arriving = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= archive.length) {
          controller.close();
        } else {
          controller.enqueue(archive.slice(sent, sent + chunk));
          sent += chunk;
        }
      },
    });

    const entries = await readTar(arriving, (_, size) => size <= 512);

    assert.deepEqual(
      entries.map(({ path, size, data }) => [path, size, data?.length ?? null]),
      sizes.map((size, index) => [`notes/${index}.md`, size, size <= 512 ? size : null]),
    );
  });
}
