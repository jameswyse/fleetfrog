import { Effect, Layer, Redacted, Stream, Queue } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Hub } from "#/rpc/Hub.ts";
import { CurrentSession, SessionService } from "#/rpc/SessionService.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { defaultAuthSettings } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AuthenticationSettings } from "./AuthenticationSettings.ts";
import { MethodDialog } from "./MethodDialog.ts";

const settings = {
  ...defaultAuthSettings,
  passwords: true,
  tailscaleAvailable: false,
  overridden: false,
  icon: null,
};

const confirmation = { settings, method: "TurnOff" } as const;

test("cancelling a method change clears the pending confirmation", () => {
  const s = Story.start(AuthenticationSettings, { route: AppRoute.Authentication() })
    .loaded("auth", { _tag: "Ready", value: settings })
    .loaded("session", { _tag: "Loading" })
    .send({ _tag: "RequestedChange", method: "TurnOff" })
    .send({ _tag: "ClosedDialog" });

  assert.equal(s.model.asking, null);
});

test("a failed authentication query offers no sign-in changes", () => {
  const scene = HtmlScene.start(AuthenticationSettings, {
    route: AppRoute.Authentication(),
  }).loaded("auth", { _tag: "Failed", message: "Try again." });

  assert(scene.query(HtmlLocator.role("alert")));
  assert.equal(scene.query(Locator.text("Sign-in methods")), undefined);
});

test(
  "storage downtime distinguishes an uncertain method change from a rejected password",
  testEffect(() => {
    const client = HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }))),
    ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

    return Effect.gen(function* () {
      const session = yield* SessionService;

      const error = yield* Effect.flip(
        session.signIn("ada@example.test", Redacted.make(crypto.randomUUID())),
      );

      assert(error.includes("access its data"));
      assert(error.includes("Try again"));
      const { hub, requests, write } = yield* testDashboard;

      const page = yield* HtmlPlay.make(AuthenticationSettings, {
        route: AppRoute.Authentication(),
      }).pipe(
        Effect.provide(
          Layer.merge(
            Layer.mock(Hub, hub),
            CurrentSession.toLayer(() => Stream.make({ _tag: "Loading" })),
          ),
        ),
      );

      const auth = yield* Queue.take(requests);
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: auth.id,
        values: [
          {
            ...settings,
            oidc: {
              providerName: "SSO",
              issuerUrl: "https://issuer.example.test",
              clientId: "dashboard",
              dashboardUrl: "https://dashboard.example.test",
              adminGroup: null,
              requiredGroup: null,
            },
          },
        ],
      });
      yield* page.click(HtmlLocator.role("switch", { name: "OpenID Connect" }));
      assert.equal(page.root.query(Locator.text("Not saved")), undefined);
      assert(page.root.query(Locator.text("Reload")));
      const play = yield* HtmlPlay.make(MethodDialog, confirmation);
      yield* play.click(HtmlLocator.role("button", { name: "Turn off sign-in" }));
      assert(play.root.query(Locator.text("access its data")));
      assert(play.root.query(Locator.text("Reload")));
      assert(play.root.query(HtmlLocator.role("dialog")));
    }).pipe(
      Effect.provide(
        Layer.merge(
          TestHost.layer(),
          SessionService.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client))),
        ),
      ),
    );
  }),
);

test(
  "only disabling the last method asks to open the dashboard to everyone",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(AuthenticationSettings, {
        route: AppRoute.Authentication(),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            Layer.mock(SessionService, {}),
            Layer.mock(Hub, hub),
            CurrentSession.toLayer(() => Stream.make({ _tag: "Loading" })),
          ),
        ),
      );

      const auth = yield* Queue.take(requests);

      for (const [name, method, other, disable] of [
        ["Email and password", "passwords", "tailscale", "Turn off passwords?"],
        ["OpenID Connect", "provider", "passwords", "Turn off OpenID Connect?"],
        ["Tailscale", "tailscale", "provider", "Turn off Tailscale sign-in?"],
      ] as const) {
        for (const another of [false, true]) {
          yield* write({
            _tag: "Chunk",
            clientId: 0,
            requestId: auth.id,
            values: [{ ...settings, passwords: false, [method]: true, [other]: another }],
          });
          yield* play.click(HtmlLocator.role("switch", { name }));
          assert(
            play.root.query(
              HtmlLocator.role("dialog", { name: another ? disable : "Turn off sign-in?" }),
            ),
          );
          yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
        }
      }
    }),
  ),
);
