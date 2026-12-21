import { Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import {
  CurrentPreferences,
  PreferencesService,
} from "#/features/preferences/PreferencesService.ts";
import {
  CurrentLayout,
  RepositoryLayoutService,
} from "#/features/projects/RepositoryLayoutService.ts";
import { Hub, LiveFleet, LiveRuns } from "#/rpc/Hub.ts";
import { CurrentSession, SessionService, type SessionState } from "#/rpc/SessionService.ts";
import { admin, testDashboard } from "#/rpc/testDashboard.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { defaultAuthSettings, type Role } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";

const open = { preferences: defaultPreferences, repositoryLayout: unsavedRepositoryLayout };

function signedIn(role: Role): SessionState {
  return {
    ...open,
    _tag: "SignedIn",
    methods: { passwords: true, provider: null, tailscale: null },
    user: { ...admin, role },
  };
}

const dashboard = Effect.fnUntraced(function* (route: AppRoute) {
  const session = yield* SubscriptionRef.make<SessionState>({ ...open, _tag: "Open" });
  const { requests, hub, write } = yield* testDashboard;

  const services = Layer.mergeAll(
    Router.memory({ routes: AppRoute, url: AppRoute.print(route) }),
    Layer.mock(SessionService, {}),
    Layer.mock(PreferencesService, {}),
    Layer.mock(RepositoryLayoutService, {}),
    Layer.mock(Hub, hub),
    CurrentSession.toLayer(() => SubscriptionRef.changes(session)),
    CurrentPreferences.toLayer(() => Stream.make(defaultPreferences)),
    LiveFleet.toLayer(() => Stream.never),
    LiveRuns.toLayer(() => Stream.never),
    CurrentLayout.toLayer(() => Stream.never),
  ).pipe(Layer.provideMerge(TestHost.layer()));

  const play = yield* HtmlPlay.make(App, { route, hash: "" }).pipe(
    Effect.provide(yield* Layer.build(services)),
  );

  if (route._tag === "Authentication") {
    const auth = yield* Queue.take(requests);
    yield* write({
      _tag: "Chunk",
      clientId: 0,
      requestId: auth.id,
      values: [
        { ...defaultAuthSettings, overridden: false, tailscaleAvailable: false, icon: null },
      ],
    });
  }

  return { play, session };
});

const passwords = HtmlLocator.role("switch", { name: "Email and password" });
const setup = HtmlLocator.role("dialog", { name: "Turn on password sign-in" });

test(
  "becoming the first admin preserves the Authentication page while setup completes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session } = yield* dashboard(AppRoute.Authentication());
      yield* play.click(HtmlLocator.role("switch", { name: "OpenID Connect" }));
      yield* play.click(passwords);
      yield* play.expect(setup).toHaveCount(1);
      yield* SubscriptionRef.set(session, signedIn("admin"));
      yield* Effect.yieldNow;
      yield* play.expect(setup).toHaveCount(1);
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      assert(play.root.query(HtmlLocator.role("link", { name: "Set up" })));
    }),
  ),
);
test(
  "a viewer change on Users discards the previous viewer's open form",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session } = yield* dashboard(AppRoute.Users());
      yield* play.click(HtmlLocator.role("button", { name: "Add user" }));
      yield* play.expect(HtmlLocator.role("dialog")).toHaveCount(1);
      yield* SubscriptionRef.set(session, signedIn("admin"));
      yield* Effect.yieldNow;
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      assert(play.root.query(HtmlLocator.role("button", { name: "Account menu for Ada" })));
    }),
  ),
);
test(
  "a viewer who cannot administer sign-in leaves Authentication and its open dialog",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session } = yield* dashboard(AppRoute.Authentication());
      yield* play.click(passwords);
      yield* play.expect(setup).toHaveCount(1);
      yield* SubscriptionRef.set(session, signedIn("user"));
      yield* Effect.yieldNow;
      yield* play.expect(setup).toBeAbsent();
      yield* play.expect(passwords).toBeAbsent();
      assert(play.root.query(HtmlLocator.role("heading", { name: "Repos" })));
    }),
  ),
);
