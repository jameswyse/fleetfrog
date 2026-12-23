import { Context, Effect, Exit, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { fleet, machine } from "#/features/actions/testActionTargets.ts";
import { FileUpload } from "#/features/library/adding/FileUpload.ts";
import {
  CurrentPreferences,
  PreferencesService,
} from "#/features/preferences/PreferencesService.ts";
import {
  CurrentLayout,
  RepositoryLayoutService,
} from "#/features/repositories/RepositoryLayoutService.ts";
import { CurrentPolling, SavePolling } from "#/features/settings/scanning/Polling.ts";
import { DashboardVersion } from "#/rpc/DashboardVersion.ts";
import { Hub, LiveFleet, LiveRuns, type HubState } from "#/rpc/Hub.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { CurrentSession, SessionService, type SessionState } from "#/rpc/SessionService.ts";
import { admin, testDashboard } from "#/rpc/testDashboard.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { defaultAuthSettings, type Role } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { App } from "./App.ts";
import { AppRoute, routing } from "./routes.ts";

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

  const hubState = yield* SubscriptionRef.make<HubState>({
    status: "Live",
    snapshot: { fleet, receivedAt: machine.pairedAt },
  });

  const services = Layer.mergeAll(
    Router.memory({ ...routing, url: AppRoute.print(route) }),
    Layer.mock(OwnerClient, {}),
    FetchHttpClient.layer,
    Layer.mock(SessionService, {
      current: SubscriptionRef.get(session),
      replaceUser: (user) =>
        SubscriptionRef.update(session, (s) => (s._tag === "SignedIn" ? { ...s, user } : s)),
    }),
    Layer.mock(PreferencesService, {}),
    Layer.mock(RepositoryLayoutService, {}),
    Layer.mock(Hub, hub),
    CurrentSession.toLayer(() => SubscriptionRef.changes(session)),
    CurrentPreferences.toLayer(() => Stream.make(defaultPreferences)),
    CurrentPolling.toLayer(() => Stream.never),
    SavePolling.toLayer(() => Effect.void),
    LiveFleet.toLayer(() => SubscriptionRef.changes(hubState)),
    LiveRuns.toLayer(() => Stream.never),
    DashboardVersion.toLayer(() => Stream.never),
    FileUpload.layer,
    CurrentLayout.toLayer(() =>
      Stream.make(unsavedRepositoryLayout.layout).pipe(Stream.concat(Stream.never)),
    ),
  ).pipe(Layer.provideMerge(TestHost.layer()));

  const context = yield* Layer.build(services);
  const play = yield* HtmlPlay.make(App, { route, hash: "" }).pipe(Effect.provide(context));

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

  return { play, session, hubState, requests, write, router: Context.get(context, Router.Router) };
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
  "switching from a signed-in admin to open access clears password setup",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session } = yield* dashboard(AppRoute.Authentication());
      yield* SubscriptionRef.set(session, signedIn("admin"));
      yield* play.expect(HtmlLocator.role("button", { name: "Account menu for Ada" })).toExist();
      yield* play.click(passwords);
      yield* play.expect(setup).toExist();
      yield* SubscriptionRef.set(session, { ...open, _tag: "Open" });
      yield* play.expect(HtmlLocator.role("button", { name: "Account menu for Ada" })).toBeAbsent();
      assert.equal(play.root.query(setup), undefined);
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

test(
  "the logo opens the first page in the navigation without a redirect",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session } = yield* dashboard(AppRoute.Account());
      const navigation = HtmlLocator.role("navigation", { name: "Main" });
      const logo = HtmlLocator.role("link", { name: "FleetFrog" });
      yield* SubscriptionRef.set(session, signedIn("admin"));
      yield* play.expect(navigation).toHaveText(/^Fleet/);
      yield* play.expect(logo).toHaveAttribute("href", "/fleet");
      yield* SubscriptionRef.set(session, signedIn("user"));
      yield* play.expect(HtmlLocator.role("link", { name: /^Fleet\b/ })).toBeAbsent();
      assert.equal(play.root.get(logo).attrs?.href, "/repos");
    }),
  ),
);

test(
  "losing admin access closes pairing and removes Fleet from navigation",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session } = yield* dashboard(AppRoute.Pair());
      const create = HtmlLocator.role("button", { name: "Create pairing code" });
      const fleetLink = HtmlLocator.role("link", { name: /^Fleet\b/ });
      yield* SubscriptionRef.set(session, signedIn("admin"));
      yield* play.expect(create).toExist();
      yield* play.expect(fleetLink).toExist();
      yield* SubscriptionRef.set(session, signedIn("user"));
      yield* play.expect(HtmlLocator.role("heading", { name: "Repos" })).toExist();
      yield* play.expect(create).toBeAbsent();
      assert.equal(play.root.query(fleetLink), undefined);
    }),
  ),
);

test(
  "a name submitted on blur reaches the account after navigation",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session, requests, write, router } = yield* dashboard(AppRoute.Account());
      yield* SubscriptionRef.set(session, signedIn("admin"));
      const name = HtmlLocator.role("textbox", { name: "Name" });
      yield* play.expect(name).toHaveCount(1);
      yield* play.focus(name);
      yield* play.type(name, "Edited name");
      yield* play.blur(name);
      const request = yield* Queue.take(requests);
      assert.equal(request.tag, "UpdateProfile");
      yield* router.navigate(AppRoute.Settings.href());
      yield* play.expect(name).toBeAbsent();
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.succeed({ ...admin, displayName: "Edited name" }),
      });
      yield* router.navigate(AppRoute.Account.href());
      yield* play.expect(name).toHaveCount(1);
      assert.equal(HtmlLocator.value(play.root.get(name)), "Edited name");
    }),
  ),
);

test(
  "an open form stays open when the hub is updated",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hubState } = yield* dashboard(AppRoute.Users());
      yield* play.click(HtmlLocator.role("button", { name: "Add user" }));
      yield* play.expect(HtmlLocator.role("dialog")).toHaveCount(1);
      yield* SubscriptionRef.update(hubState, (hub) => ({ ...hub, status: "Outdated" as const }));
      yield* play.expect(HtmlLocator.role("button", { name: "Reload" })).toExist();
      assert(play.root.query(HtmlLocator.role("dialog")));
    }),
  ),
);

const usage = { route: AppRoute.Usage({}), hash: "" };
const story = () => Story.start(App, usage).loaded("session", signedIn("admin"));

test("opening another page loads the version the hub now serves", () => {
  const opened = story()
    .loaded("version", "Replaced")
    .send({ _tag: "ChangedRoute", route: AppRoute.Library({}), hash: "" });

  assert.deepEqual(
    opened.pending.map(({ command }) => command.name),
    ["web/Reload"],
  );
});

test("a new version doesn't reload the page someone is using", () => {
  const filtered = story()
    .loaded("version", "Replaced")
    .send({
      _tag: "ChangedRoute",
      route: AppRoute.Usage({ search: { measure: "tokens" } }),
      hash: "",
    });

  assert.equal(filtered.pending.length, 0);
});

test("a page the hub can no longer talk to reloads by itself", () => {
  const replaced = story().loaded("version", "Incompatible");

  assert.deepEqual(
    replaced.pending.map(({ command }) => command.name),
    ["web/ReloadUnlessEditing"],
  );
});
