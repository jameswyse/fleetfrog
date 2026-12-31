import { Effect, Layer, Ref } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ConnectGithub, githubPermissions, TokenForm } from "./TokenForm.ts";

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

test("billing access is optional again after disconnecting a personal account", () => {
  const props = {
    connected: false,
    account: null,
    dialog: null,
    permissions: githubPermissions("personal"),
  };

  const scene = HtmlScene.start(TokenForm, props);
  const permission = HtmlLocator.role("checkbox", { name: /GitHub Actions costs in Usage/ });

  const plan = () =>
    new URL(
      scene.get(HtmlLocator.role("link", { name: /Create a token/ })).attrs?.href ?? "",
    ).searchParams.get("plan");

  assert.equal(plan(), null);
  scene.change(permission, { checked: true });
  assert.equal(plan(), "read");
  scene.props({ ...props, connected: true }).props(props);
  assert.equal(plan(), null);
  assert.equal(HtmlLocator.checked(scene.get(permission)), false);
});

test("workflow results and running jobs need Actions read without billing or Contents access", () => {
  const scene = HtmlScene.start(TokenForm, {
    connected: false,
    account: null,
    dialog: null,
    permissions: githubPermissions("personal"),
  });

  const url = () =>
    new URL(scene.get(HtmlLocator.role("link", { name: /Create a token/ })).attrs?.href ?? "")
      .searchParams;

  assert.equal(url().get("actions"), null);
  scene.change(
    HtmlLocator.role("checkbox", {
      name: /GitHub Actions results and running jobs for private repos/,
    }),
    {
      checked: true,
    },
  );
  assert.equal(url().get("actions"), "read");
  assert.equal(url().get("contents"), null);
  assert.equal(url().get("plan"), null);
  assert.equal(url().get("pull_requests"), "read");
});
