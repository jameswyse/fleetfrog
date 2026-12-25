import { Effect, Layer, Ref } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ConnectGithub, TokenForm } from "./TokenForm.ts";

test(
  "a password or classic token never leaves the browser, and the hub's refusal of a real one is shown",
  testEffect(() =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);

      const hub = Layer.mock(Hub, {
        write: () =>
          Ref.update(sent, (count) => count + 1).pipe(
            Effect.andThen(new HubRequestFailed({ message: "GitHub doesn't accept this token." })),
          ),
      });

      const play = yield* HtmlPlay.make(TokenForm, {
        connected: false,
        account: null,
        dialog: null,
      }).pipe(Effect.provide(hub));

      const submit = (token: string) =>
        play.fire(Locator.attr("novalidate"), "submit", {
          fields: { token },
          entries: [["token", token]],
        });

      yield* submit("ghp_classic");
      assert(play.root.query(Locator.text("Enter a fine-grained token.")));
      assert.equal(yield* Ref.get(sent), 0);

      yield* submit(" github_pat_seed ");
      assert(play.root.query(Locator.text("GitHub doesn't accept this token.")));
      assert.equal(play.root.query(Locator.text("Enter a fine-grained token.")), undefined);
      assert.equal(yield* Ref.get(sent), 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("disconnecting GitHub leaves a token that is still being checked in progress", () => {
  const scene = HtmlScene.start(TokenForm, { connected: true, account: null, dialog: null });

  scene
    .fire(Locator.attr("novalidate"), "submit", {
      fields: { token: "github_pat_seed" },
      entries: [["token", "github_pat_seed"]],
    })
    .keepPending(ConnectGithub)
    .props({ connected: false, account: null, dialog: null });

  assert(scene.query(HtmlLocator.role("button", { name: "Checking the token…" })));
});
