import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { defaultAuthSettings } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { OidcSettings } from "./OidcSettings.ts";
import { ClearSecret, ProviderForm, SaveProvider } from "./ProviderForm.ts";

const origin = "https://dashboard.example.test";

const props = {
  settings: { ...defaultAuthSettings, overridden: false, tailscaleAvailable: false, icon: null },
  turningOn: true,
  origin,
};

test("a saved provider which could not be enabled still needs attention", () => {
  const story = Story.start(ProviderForm, {
    ...props,
    settings: { ...props.settings, passwords: true },
  })
    .send({
      _tag: "Submitted",
      settings: {
        providerName: "SSO",
        issuerUrl: "https://issuer.example.test",
        clientId: "dashboard",
        clientSecret: null,
        dashboardUrl: origin,
        adminGroup: null,
        requiredGroup: null,
      },
    })
    .expectExact(SaveProvider)
    .resolve(SaveProvider, {
      _tag: "ActivationFailed",
      message: "Session ended",
    });

  assert.equal(story.model.pending, false);
  assert.equal(story.model.ok, false);
  assert.equal(story.model.result, "Session ended");
});

test("an unavailable provider cannot be mistaken for one that has never been configured", () => {
  const scene = HtmlScene.start(OidcSettings, { route: AppRoute.Oidc() }).loaded("auth", {
    _tag: "Failed",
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
        dashboardUrl: origin,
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
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          Router.memory({ routes: AppRoute }),
          Layer.mock(Hub, {
            request: () => Effect.fail(new HubRequestFailed({ message: "Provider unreachable" })),
          }),
          Layer.mock(SessionService, {}),
        ),
      ),
    ),
  ),
);

test("live provider changes update the callback before a user starts editing", () => {
  const scene = HtmlScene.start(ProviderForm, props).props({
    ...props,
    settings: {
      ...props.settings,
      oidc: {
        providerName: "SSO",
        issuerUrl: "https://issuer.example.test",
        clientId: "dashboard",
        dashboardUrl: "https://public.example.test",
        adminGroup: null,
        requiredGroup: null,
      },
    },
  });

  assert(scene.query(Locator.text("https://public.example.test/auth/oidc/callback")));
});

test("a saved provider draft no longer masks another administrator's changes", () => {
  const oidc = {
    providerName: "SSO",
    issuerUrl: "https://issuer.example.test",
    clientId: "dashboard",
    dashboardUrl: origin,
    adminGroup: null,
    requiredGroup: null,
  };

  const updated = {
    ...oidc,
    providerName: "Updated",
    dashboardUrl: "https://public.example.test",
    requiredGroup: "new-group",
  };

  const group = HtmlLocator.role("textbox", { name: "Required group (optional)" });
  const name = HtmlLocator.role("textbox", { name: "Name" });

  for (const result of [
    { _tag: "Saved" },
    { _tag: "ActivationFailed", message: "Try again." },
  ] as const) {
    const scene = HtmlScene.start(ProviderForm, props)
      .expectMount(ClearSecret({ issuerUrl: "", clientId: "", revision: 0 }))
      .type(name, oidc.providerName)
      .type(group, "old-group")
      .type(HtmlLocator.role("textbox", { name: "Dashboard URL" }), origin)
      .fire(Locator.attr("novalidate"), "submit", {
        fields: { ...oidc, requiredGroup: "old-group" },
        entries: [],
      })
      .resolve(SaveProvider, result)
      .props({ ...props, settings: { ...props.settings, oidc: updated } });

    assert.equal(HtmlLocator.value(scene.get(name)), "Updated");
    assert(scene.query(Locator.text("https://public.example.test/auth/oidc/callback")));
    scene
      .type(name, "Renamed")
      .submit(Locator.attr("novalidate"))
      .expectExact(
        SaveProvider.make({
          settings: { ...updated, providerName: "Renamed", clientSecret: null },
          enable: true,
          signInOn: false,
        }),
      );
  }
});
