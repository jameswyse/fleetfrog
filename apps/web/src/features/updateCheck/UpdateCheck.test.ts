import { Effect, Exit, Layer, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { controlledHub, takeRequest } from "#/features/fleet/testFleet.ts";
import { UpdateCheckFailed } from "@fleetfrog/protocol/dashboard/rpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { UpdateCheck } from "./UpdateCheck.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const whatsNew = HtmlLocator.role("link", { name: /^What's new/ });
const status = HtmlLocator.role("status");

for (const place of ["Menu", "Page"] as const) {
  test(
    `a failed check can be tried again, and says when the hub is up to date (${place})`,
    testEffect(() =>
      Effect.gen(function* () {
        const { sent, write, hub } = yield* controlledHub;

        const play = yield* HtmlPlay.make(UpdateCheck, { newerVersion: null, place }).pipe(
          Effect.provide(yield* Layer.build(hub)),
        );

        const answer = Effect.fnUntraced(function* (
          exit: Exit.Exit<{ readonly newerVersion: string | null }, UpdateCheckFailed>,
        ) {
          const { id } = yield* takeRequest(sent, "CheckForUpdates");
          yield* write({ _tag: "Exit", clientId: 0, requestId: id, exit });
          yield* TestHost.settle;
        });

        yield* play.expect(status).toHaveText("");
        yield* play.click(button("Check for updates"));
        yield* play.click(button("Checking…")).pipe(Effect.flatMap(() => play.expectIgnored()));
        yield* play.expect(status).toHaveText("Checking…");
        yield* answer(Exit.fail(new UpdateCheckFailed()));
        assert.equal(yield* Queue.size(sent), 0);

        yield* play.expect(status).toHaveText("Couldn't check. Try again");
        yield* play.click(button("Couldn't check. Try again"));
        yield* answer(Exit.succeed({ newerVersion: null }));

        yield* play.expect(status).toHaveText("You're up to date");
        yield* play.click(button("You're up to date"));
        yield* answer(Exit.succeed({ newerVersion: "99.0.0" }));

        yield* play.expect(status).toHaveText("FleetFrog 99.0.0 is available");
        yield* play.expect(HtmlLocator.role("button")).toBeAbsent();
        assert.match(String(play.root.get(whatsNew).attrs?.href), /v99\.0\.0$/);
        yield* play.expect(HtmlLocator.role("link", { name: /^How to update/ })).toExist();
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a release the hub already knows about shows without asking or announcing it",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* controlledHub;

      const play = yield* HtmlPlay.make(UpdateCheck, { newerVersion: "1.2.0", place: "Menu" }).pipe(
        Effect.provide(yield* Layer.build(hub)),
      );

      yield* play.expect(status).toHaveText("");
      assert(play.root.query(whatsNew));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
