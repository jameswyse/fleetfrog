import { Context, Schema, Deferred, Effect, Fiber, Layer, Redacted, Stream, Queue } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { sessionFailure } from "#/features/account/signInFailures.ts";
import { Hub, LiveFleet } from "#/rpc/Hub.ts";
import { CurrentSession, SessionService } from "#/rpc/SessionService.ts";
import { admin, testDashboard } from "#/rpc/testDashboard.ts";
import { Session } from "@fleetfrog/protocol/dashboard/auth";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { defaultAuthSettings, UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AuthenticationSettings } from "./AuthenticationSettings.ts";
import { MethodDialog } from "./MethodDialog.ts";

const settings = {
  ...defaultAuthSettings,
  passwords: true,
  tailscaleAvailable: false,

  icon: null,
};

const confirmation = {
  settings: { ...settings, tailscale: true },
  method: "DisablePasswords",
  tailscaleLogin: null,
} as const;

test("cancelling a method change clears the pending confirmation", () => {
  const s = Story.start(AuthenticationSettings, { route: AppRoute.Authentication() })
    .loaded("auth", { _tag: "Ready", value: settings })
    .loaded("session", { _tag: "Loading" })
    .keepPending("fleet")
    .send({ _tag: "RequestedChange", method: "DisablePasswords" })
    .send({ _tag: "ClosedDialog" });

  assert.equal(s.model.asking, null);
});

test("an unsuccessful edit leaves the provider on and explains that the change wasn't saved", () => {
  const scene = HtmlScene.start(AuthenticationSettings, {
    route: AppRoute.Authentication({ search: { failure: "NotInAdminGroup" } }),
  }).loaded("auth", { _tag: "Ready", value: { ...settings, provider: true } });

  assert(scene.query(Locator.text("Your OpenID Connect changes weren't saved. ")));
  assert.equal(scene.query(Locator.text("OpenID Connect is still off. ")), undefined);
});

test("a failed authentication query offers no sign-in changes", () => {
  const scene = HtmlScene.start(AuthenticationSettings, {
    route: AppRoute.Authentication(),
  }).loaded("auth", { _tag: "Failed", retrying: true, message: "Try again." });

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

      assert(sessionFailure(error, "login").includes("access its data"));
      assert(sessionFailure(error, "login").includes("Try again"));
      const { hub, requests, write } = yield* testDashboard;

      const page = yield* HtmlPlay.make(AuthenticationSettings, {
        route: AppRoute.Authentication(),
      }).pipe(
        Effect.provide([
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.never),
          CurrentSession.toLayer(() => Stream.make({ _tag: "Loading" })),
        ]),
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
              adminGroup: null,
              requiredGroup: null,
            },
          },
        ],
      });
      yield* page.click(HtmlLocator.role("switch", { name: "OpenID Connect" }));
      assert(page.root.query(HtmlLocator.role("button", { name: "Sign in with SSO" })));
      const play = yield* HtmlPlay.make(MethodDialog, confirmation);
      yield* play.click(HtmlLocator.role("button", { name: "Turn off passwords" }));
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
  "the only sign-in method stays on until another is on",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(AuthenticationSettings, {
        route: AppRoute.Authentication(),
      }).pipe(
        Effect.provide([
          TestHost.layer(),
          Layer.mock(SessionService, {}),
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.never),
          CurrentSession.toLayer(() => Stream.make({ _tag: "Loading" })),
        ]),
      );

      const auth = yield* Queue.take(requests);

      for (const [name, method, other, disable] of [
        ["Email and password", "passwords", "tailscale", "Turn off passwords?"],
        ["OpenID Connect", "provider", "passwords", "Turn off OpenID Connect?"],
        ["Tailscale", "tailscale", "provider", "Turn off Tailscale sign-in?"],
      ] as const) {
        const toggle = HtmlLocator.role("switch", { name });

        const turnedOn = (methods: Partial<typeof settings>) =>
          write({
            _tag: "Chunk",
            clientId: 0,
            requestId: auth.id,
            values: [{ ...settings, passwords: false, tailscaleAvailable: true, ...methods }],
          });

        yield* turnedOn({ [method]: true });
        yield* play.expect(toggle).toBeDisabled();
        yield* play
          .expect(Locator.text("Turn on another sign-in method before turning this one off."))
          .toHaveCount(1);

        yield* turnedOn({ [method]: true, [other]: true });
        yield* play.expect(toggle).toBeDisabled(false);
        yield* play.click(toggle);
        assert(play.root.query(HtmlLocator.role("dialog", { name: disable })));
        yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      }
    }),
  ),
);

const encodeSession = Schema.encodeSync(Schema.toCodecJson(Session));

const signedIn = Session.cases.SignedIn.make({
  user: admin,
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
  methods: { passwords: true, provider: null, tailscale: null },
});

test(
  "turning on Tailscale names the login that will be linked",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(AuthenticationSettings, {
        route: AppRoute.Authentication(),
      }).pipe(
        Effect.provide([
          TestHost.layer(),
          Layer.mock(SessionService, {}),
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.never),
          CurrentSession.toLayer(() =>
            Stream.make({ ...signedIn, tailscaleLogin: "ada@example.com" }),
          ),
        ]),
      );

      const auth = yield* Queue.take(requests);
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: auth.id,
        values: [{ ...settings, tailscaleAvailable: true }],
      });
      yield* play.click(HtmlLocator.role("switch", { name: "Tailscale" }));
      assert(play.root.query(Locator.text("Tailscale login ada@example.com will be linked")));
    }),
  ),
);

const tailnet = Session.cases.SignedIn.make({
  ...signedIn,
  methods: { ...signedIn.methods, tailscale: { identity: null } },
  user: { ...admin, id: UserId.make(crypto.randomUUID()), linkedToTailscale: true },
});

const tab = Effect.fnUntraced(function* (client: HttpClient.HttpClient) {
  const layer = SessionService.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
  );

  const session = Context.get(yield* Layer.build(layer), SessionService);
  yield* session.changes.pipe(
    Stream.filter((current) => current._tag === "SignedIn"),
    Stream.runHead,
  );

  return session;
});

const controlledTab = Effect.gen(function* () {
  const requests = yield* Queue.unbounded<Deferred.Deferred<Session>>();

  const client = HttpClient.make((request) =>
    Effect.gen(function* () {
      const reply = yield* Deferred.make<Session>();
      yield* Queue.offer(requests, reply);
      const session = yield* Deferred.await(reply);

      return HttpClientResponse.fromWeb(request, Response.json(encodeSession(session)));
    }),
  ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

  const opening = yield* tab(client).pipe(Effect.forkChild);
  yield* Deferred.succeed(yield* Queue.take(requests), signedIn);
  const active = yield* Fiber.join(opening);

  return { active, next: Queue.take(requests) };
});

test(
  "a delayed refresh can't undo a confirmed sign-in method change",
  testEffect(() =>
    Effect.gen(function* () {
      const { active, next } = yield* controlledTab;

      const withTailscale = Session.cases.SignedIn.make({
        ...signedIn,
        methods: { ...signedIn.methods, tailscale: { identity: null } },
      });

      const refresh = yield* active.refresh().pipe(Effect.forkChild);
      const delayed = yield* next;

      const change = yield* active
        .changeMethods({ _tag: "EnableTailscale" })
        .pipe(Effect.forkChild);

      yield* Deferred.succeed(yield* next, withTailscale);
      yield* Fiber.join(change);
      yield* Deferred.succeed(delayed, signedIn);
      yield* Fiber.join(refresh);
      assert.deepEqual(yield* active.current, withTailscale);
    }),
  ),
);

test(
  "a profile save keeps its new name without hiding an account switch found by a refresh",
  testEffect(() =>
    Effect.gen(function* () {
      const { active, next } = yield* controlledTab;

      const saveDuringRefresh = Effect.fnUntraced(function* (displayName: string, result: Session) {
        const refresh = yield* active.refresh().pipe(Effect.forkChild);
        const reply = yield* next;
        yield* active.replaceUser({ ...admin, displayName });
        yield* Deferred.succeed(reply, result);
        yield* Fiber.join(refresh);
      });

      yield* saveDuringRefresh("Changed", signedIn);
      assert.deepEqual(yield* active.current, {
        ...signedIn,
        user: { ...admin, displayName: "Changed" },
      });
      yield* saveDuringRefresh("Changed again", tailnet);
      assert.equal((yield* active.current)._tag, "AccountChanged");
    }),
  ),
);

test(
  "a new sign-in hides the old account through a late settings reply and a failed lookup",
  testEffect(() =>
    Effect.gen(function* () {
      const replies = yield* Queue.unbounded<Response>();
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const client = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.method === "POST") {
            yield* Deferred.succeed(sent, undefined);
            yield* Deferred.await(release);

            return HttpClientResponse.fromWeb(request, Response.json(encodeSession(signedIn)));
          }

          return HttpClientResponse.fromWeb(request, yield* Queue.take(replies));
        }),
      ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

      const before = Session.cases.SignedIn.make({ ...signedIn, methods: tailnet.methods });
      const after = Session.cases.SignedIn.make({ ...signedIn, user: tailnet.user });
      yield* Queue.offer(replies, Response.json(encodeSession(before)));
      const original = yield* tab(client);

      const saving = yield* original
        .changeMethods({ _tag: "DisableTailscale" })
        .pipe(Effect.forkChild);

      yield* Deferred.await(sent);
      yield* Queue.offer(replies, Response.json(encodeSession(after)));
      yield* tab(client);
      yield* original.changes.pipe(
        Stream.filter((state) => state._tag === "Loading"),
        Stream.runHead,
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(saving);
      assert.equal((yield* original.current)._tag, "Loading");
      yield* Queue.offer(replies, new Response(null, { status: 503 }));
      yield* original.changes.pipe(
        Stream.filter((state) => state._tag === "Unreachable"),
        Stream.runHead,
      );
      yield* original.replaceUser({ ...admin, displayName: "Changed" });
      assert.equal((yield* original.current)._tag, "Unreachable");
      yield* Queue.offer(replies, Response.json(encodeSession(after)));
      yield* TestClock.adjust("2 seconds");
      yield* original.changes.pipe(
        Stream.filter((state) => state._tag !== "Unreachable"),
        Stream.runHead,
      );
      assert.equal((yield* original.current)._tag, "AccountChanged");
    }),
  ),
);

test(
  "a cookie change observed before the reply still lets the submitting tab switch accounts",
  testEffect(() =>
    Effect.gen(function* () {
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let current = signedIn;

      const client = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.method === "POST") {
            current = tailnet;
            yield* Deferred.succeed(sent, undefined);
            yield* Deferred.await(release);
          }

          return HttpClientResponse.fromWeb(request, Response.json(encodeSession(current)));
        }),
      ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

      const active = yield* tab(client);

      const submission = yield* active.signInWithTailscale.pipe(Effect.forkChild);

      yield* Deferred.await(sent);
      yield* tab(client);
      yield* active.changes.pipe(
        Stream.filter((state) => state._tag === "AccountChanged"),
        Stream.runHead,
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(submission);
      assert.deepEqual(yield* active.current, tailnet);
    }),
  ),
);

test(
  "signing in to another account switches the submitting tab and clears the previous account in other tabs",
  testEffect(() =>
    Effect.gen(function* () {
      const sent = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let delay = false;

      const client = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (delay && request.method === "GET") {
            yield* Deferred.succeed(sent, undefined);
            yield* Deferred.await(release);
          }

          return HttpClientResponse.fromWeb(
            request,
            Response.json(encodeSession(request.method === "GET" ? signedIn : tailnet)),
          );
        }),
      ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

      const sibling = yield* tab(client);
      const active = yield* tab(client);
      delay = true;
      const refresh = yield* active.refresh().pipe(Effect.forkChild);
      yield* Deferred.await(sent);
      yield* active.signInWithTailscale;
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(refresh);
      assert.deepEqual(yield* active.current, tailnet);
      yield* sibling.changes.pipe(
        Stream.filter((current) => current._tag === "AccountChanged"),
        Stream.runHead,
      );
      assert.equal((yield* sibling.current)._tag, "AccountChanged");
    }),
  ),
);

test(
  "a confirmed sign-in method change updates the session after navigating away",
  testEffect(() =>
    Effect.gen(function* () {
      const sent = yield* Deferred.make<void>();
      const confirmed = yield* Deferred.make<void>();

      const client = HttpClient.make((request) =>
        request.method === "GET"
          ? Effect.succeed(
              HttpClientResponse.fromWeb(request, Response.json(encodeSession(signedIn))),
            )
          : Deferred.succeed(sent, undefined).pipe(
              Effect.andThen(Deferred.await(confirmed)),
              Effect.as(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json(encodeSession({ ...signedIn, methods: tailnet.methods })),
                ),
              ),
            ),
      ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

      yield* Effect.gen(function* () {
        const session = yield* SessionService;
        yield* session.changes.pipe(
          Stream.filter((current) => current._tag === "SignedIn"),
          Stream.runHead,
        );

        const page = yield* session
          .changeMethods({ _tag: "EnableTailscale" })
          .pipe(Effect.forkChild);

        yield* Deferred.await(sent);
        yield* Fiber.interrupt(page);
        yield* Deferred.succeed(confirmed, undefined);

        const changed = yield* session.changes.pipe(
          Stream.filter(
            (current) => current._tag === "SignedIn" && current.methods.tailscale !== null,
          ),
          Stream.runHead,
        );

        assert.equal(changed._tag, "Some");
      }).pipe(
        Effect.provide(SessionService.layer),
        Effect.provideService(HttpClient.HttpClient, client),
      );
    }),
  ),
);
