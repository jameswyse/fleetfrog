import { Deferred, Effect, Layer, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { admin } from "#/rpc/testDashboard.ts";
import { noticeSaying, playWithToasts } from "#/ui/testToasts.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesService } from "../preferences/PreferencesService.ts";
import { UserMenu } from "./UserMenu.ts";

const unknownVersion = { version: null, commit: null, newerVersion: null };

const signedIn = {
  _tag: "SignedIn",
  methods: { passwords: true, provider: null, tailscale: null },
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
  user: {
    id: "f5e72945-9dfe-4537-9617-cd0af1b41e7c",
    email: "person@example.test",
    displayName: "Person",
    role: "user",
    avatar: { _tag: "None" },
    displayNameFromProvider: false,
    hasPassword: true,
    linkedToProvider: false,
    linkedToTailscale: false,
    createdAt: "2026-01-01T00:00:00Z",
    lastSignedInAt: null,
  },
};

function sessions(logout: () => Effect.Effect<void>, read = () => signedIn) {
  const client = HttpClient.make((request, url) => {
    if (url.pathname === "/auth/session") {
      return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(read())));
    }

    assert.equal(request.method, "POST");
    assert.equal(url.pathname, "/auth/logout");

    return logout().pipe(
      Effect.as(HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }))),
    );
  }).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

  return SessionService.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)));
}

const currentUser = Effect.gen(function* () {
  const session = yield* SessionService;
  yield* session.changes.pipe(
    Stream.filter((s) => s._tag !== "Loading"),
    Stream.runHead,
  );
  const current = yield* session.current;
  assert(current._tag === "SignedIn");

  return current;
});

test(
  "a session refresh that discovers a different account requires a reload",
  testEffect(() => {
    let current = signedIn;

    return Effect.gen(function* () {
      const session = yield* SessionService;
      yield* currentUser;
      current = { ...signedIn, user: { ...signedIn.user, id: crypto.randomUUID() } };
      yield* session.refresh();
      assert.equal((yield* session.current)._tag, "AccountChanged");
    }).pipe(
      Effect.provide(
        sessions(
          () => Effect.void,
          () => current,
        ),
      ),
    );
  }),
);

test(
  "a 503 on sign-out leaves the current session in place and reports the failure",
  testEffect(() =>
    Effect.gen(function* () {
      const session = yield* SessionService;
      const before = yield* currentUser;

      const failure = yield* Effect.flip(session.signOut);
      assert(failure._tag === "HttpClientError");
      assert.equal(failure.reason._tag, "StatusCodeError");
      assert.deepEqual(yield* session.current, before);
    }).pipe(Effect.provide(sessions(() => Effect.void))),
  ),
);

test(
  "an unanswered sign-out can be retried after dismissing the menu",
  testEffect(() => {
    let attempts = 0;

    return Effect.gen(function* () {
      const session = yield* SessionService;
      const before = yield* currentUser;

      const play = yield* playWithToasts((h) =>
        UserMenu(h, {
          props: { ...unknownVersion, user: before.user, colorScheme: "system" },
        }),
      );

      const menu = HtmlLocator.role("button", { name: /Account menu/ });
      const signOut = HtmlLocator.role("button", { name: /sign out|retry sign-out/i });
      yield* play.click(menu);
      yield* play.click(signOut);
      yield* play.click(HtmlLocator.role("button", { name: /Signing out/ }));
      assert.equal(attempts, 1);
      yield* play.click(menu);
      yield* TestClock.adjust("1 minute");
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      const failure = "Couldn't confirm sign-out. Try again.";
      assert(play.root.query(noticeSaying(failure)));
      yield* play.click(menu);
      const inMenu = Locator.text(failure).pipe(Locator.inside(HtmlLocator.role("dialog")));
      assert(play.root.query(inMenu));
      assert(!play.root.query(noticeSaying(failure)));
      yield* play.click(signOut);
      assert.equal(attempts, 2);
      assert(play.root.query(inMenu));
      yield* play.click(menu);
      assert(play.root.query(noticeSaying(failure)));
      yield* play.click(menu);
      assert(play.root.query(inMenu));
      yield* play.click(menu);
      assert(!play.root.query(noticeSaying(failure)));
      assert.deepEqual(yield* session.current, before);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          sessions(() => (++attempts === 1 ? Effect.never : Effect.void)),
          Layer.mock(Hub, {}),
          Layer.succeed(PreferencesService, {
            current: Effect.succeed(defaultPreferences),
            changes: Stream.empty,
            loaded: Stream.empty,
            change: () => Effect.void,
          }),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
    );
  }),
);

test(
  "a theme that fails to save is reported to someone who has closed the menu",
  testEffect(() =>
    Effect.gen(function* () {
      const decision = yield* Deferred.make<never, HubRequestFailed>();
      const menu = HtmlLocator.role("button", { name: "Preferences" });

      const play = yield* playWithToasts((h) =>
        UserMenu(h, { props: { ...unknownVersion, user: null, colorScheme: "system" } }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(Hub, {}),
            Layer.mock(SessionService, {}),
            Layer.mock(PreferencesService, { change: () => Deferred.await(decision) }),
          ).pipe(Layer.provideMerge(TestHost.layer())),
        ),
      );

      yield* play.click(menu);
      yield* play.click(HtmlLocator.role("button", { name: "Dark" }));
      yield* play.click(menu);
      yield* Deferred.fail(decision, new HubRequestFailed({ message: "Check your connection" }));
      yield* play.expect(noticeSaying("Couldn't save your theme")).toExist();
      assert(play.root.query(noticeSaying("Couldn't save your theme")));
    }),
  ),
);

test(
  "admins and hubs without sign-in can check for updates from the menu, and regular users can't",
  testEffect(() =>
    Effect.gen(function* () {
      const current = { colorScheme: "system", version: "1.1.0", commit: null } as const;

      for (const [user, offered] of [
        [null, 1],
        [admin, 1],
        [{ ...admin, role: "user" }, 0],
      ] as const) {
        const play = yield* HtmlPlay.make(UserMenu, { ...current, newerVersion: null, user });
        yield* play.click(HtmlLocator.role("button"));
        const check = HtmlLocator.role("button", { name: "Check for updates" });
        assert.equal(play.root.all(check).length, offered);
      }
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        Layer.mock(Hub, {}),
        Layer.mock(SessionService, {}),
        Layer.mock(PreferencesService, {}),
      ]),
    ),
  ),
);
