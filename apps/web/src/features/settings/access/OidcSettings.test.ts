import { Effect, Exit, Fiber, Layer, Queue } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { defaultAuthSettings } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { OidcSettings } from "./OidcSettings.ts";
import { ClearSecret, ProviderForm, SaveProvider } from "./ProviderForm.ts";

const origin = "https://dashboard.example.test";

const props = {
  settings: { ...defaultAuthSettings, tailscaleAvailable: false, icon: null },
  turningOn: true,
  origin,
};

const provider = {
  providerName: "SSO",
  issuerUrl: "https://issuer.example.test",
  clientId: "dashboard",
  adminGroup: null,
  requiredGroup: null,
};

test(
  "saving a provider for activation starts sign-in after discovery",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, write, requests } = yield* testDashboard;
      const services = Layer.mock(Hub, hub);

      const page = yield* SaveProvider.make({
        settings: provider,
        enable: true,
      }).effect.pipe(
        Effect.provide(SaveProvider.layer.pipe(Layer.provide(services))),
        Effect.forkChild,
      );

      const discovery = yield* Queue.take(requests);
      assert.equal(discovery.tag, "SetOidcSettings");

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: discovery.id,
        exit: Exit.succeed({ turnedOff: false }),
      });
      yield* TestHost.settle;
      assert.equal((yield* Fiber.join(page))._tag, "RequestedSignIn");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("a change that turns off the provider explains how to turn it back on", () => {
  const story = Story.start(ProviderForm, { ...props, turningOn: false })
    .send({ _tag: "Submitted", settings: { ...provider, clientSecret: null } })
    .expectExact(SaveProvider)
    .resolve(SaveProvider, { _tag: "Saved", turnedOff: true });

  assert.equal(story.model.pending, false);
  assert(story.model.result.includes("OpenID Connect is off"));
  assert(story.model.result.includes("Sign-in"));
});

test("an unavailable provider cannot be mistaken for one that has never been configured", () => {
  const scene = HtmlScene.start(OidcSettings, { route: AppRoute.Oidc() }).loaded("auth", {
    _tag: "Failed",
    retrying: true,
    message: "Try again.",
  });

  assert(scene.query(HtmlLocator.role("alert")));
});

test(
  "the provider form marks required fields and a corrected submission can report a hub refusal",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ProviderForm, props);
      const save = HtmlLocator.role("button", { name: /Save and sign in/ });
      yield* play.click(save);
      assert(play.root.query(Locator.text("Enter a name for the sign-in button.")));

      const fields = {
        providerName: "SSO",
        issuerUrl: "https://issuer.example.test",
        clientId: "dashboard",
      };

      yield* play.fire(Locator.attr("novalidate"), "submit", {
        fields,
        entries: Object.entries(fields),
      });
      assert(play.root.query(Locator.text("Provider unreachable")));
      assert.equal(
        play.root.query(Locator.text("Enter a name for the sign-in button.")),
        undefined,
      );
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        Router.memory(routing),
        Layer.mock(Hub, {
          write: () => Effect.fail(new HubRequestFailed({ message: "Provider unreachable" })),
        }),
      ]),
    ),
  ),
);

test("the redirect address to register follows the address the dashboard is open at", () => {
  const scene = HtmlScene.start(ProviderForm, props);

  assert(scene.query(Locator.text("https://dashboard.example.test/auth/oidc/callback")));
});

test("a saved provider draft no longer masks another administrator's changes", () => {
  const oidc = {
    providerName: "SSO",
    issuerUrl: "https://issuer.example.test",
    clientId: "dashboard",
    adminGroup: null,
    requiredGroup: null,
  };

  const updated = {
    ...oidc,
    providerName: "Updated",
    requiredGroup: "new-group",
  };

  const group = HtmlLocator.role("textbox", { name: "Sign-in group (optional)" });
  const name = HtmlLocator.role("textbox", { name: "Name" });

  for (const result of [
    { _tag: "Saved", turnedOff: false },
    { _tag: "Saved", turnedOff: true },
  ] as const) {
    const scene = HtmlScene.start(ProviderForm, props)
      .expectMount(ClearSecret({ issuerUrl: "", clientId: "", revision: 0 }))
      .type(name, oidc.providerName)
      .type(group, "old-group")
      .fire(Locator.attr("novalidate"), "submit", {
        fields: { ...oidc, requiredGroup: "old-group" },
        entries: [],
      })
      .resolve(SaveProvider, result)
      .props({ ...props, settings: { ...props.settings, oidc: updated } });

    assert.equal(HtmlLocator.value(scene.get(name)), "Updated");
    scene
      .type(name, "Renamed")
      .submit(Locator.attr("novalidate"))
      .expectExact(
        SaveProvider.make({
          settings: { providerName: "Renamed" },
          enable: true,
        }),
      );
  }
});

test("reverting a draft lets another admin's rename through before a group save", () => {
  const name = HtmlLocator.role("textbox", { name: "Name" });
  const settings = { ...props.settings, oidc: provider };

  const scene = HtmlScene.start(ProviderForm, { ...props, settings })
    .expectMount(
      ClearSecret({ issuerUrl: provider.issuerUrl, clientId: provider.clientId, revision: 0 }),
    )
    .type(name, "Temporary")
    .type(name, provider.providerName + " ")
    .type(HtmlLocator.role("textbox", { name: "Admin group (optional)" }), "ops")
    .props({ ...props, settings: { ...settings, oidc: { ...provider, providerName: "Other" } } })
    .submit(Locator.attr("novalidate"))
    .expectExact(SaveProvider.make({ settings: { adminGroup: "ops" }, enable: true }));

  assert.equal(HtmlLocator.value(scene.get(name)), "Other");
});

test("correcting the client after a failed save clears the secret for the old client", () => {
  const scene = HtmlScene.start(ProviderForm, {
    ...props,
    settings: { ...props.settings, oidc: provider },
  })
    .expectMount(
      ClearSecret({ issuerUrl: provider.issuerUrl, clientId: provider.clientId, revision: 0 }),
    )
    .submit(Locator.attr("novalidate"))
    .resolve(SaveProvider, { _tag: "Failed", message: "Try again." })
    .type(HtmlLocator.role("textbox", { name: "Client ID" }), "corrected")
    .expectMount(
      ClearSecret({ issuerUrl: provider.issuerUrl, clientId: "corrected", revision: 0 }),
    );

  assert.equal(
    HtmlLocator.value(scene.get(HtmlLocator.role("textbox", { name: "Client ID" }))),
    "corrected",
  );
});
