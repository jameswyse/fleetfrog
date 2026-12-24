import { Context, Effect, Exit, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { checkout, fleet, machine, repository } from "#/features/actions/testActionTargets.ts";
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
import { BatchId, type ActionBatch, type RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { defaultAuthSettings, UserId, type Role } from "@fleetfrog/protocol/domain/user";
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

const dashboard = Effect.fnUntraced(function* (
  route: AppRoute,
  viewer: SessionState = { ...open, _tag: "Open" },
) {
  const session = yield* SubscriptionRef.make(viewer);
  const { requests, hub, write } = yield* testDashboard;

  const hubState = yield* SubscriptionRef.make<HubState>({
    status: "Live",
    snapshot: { fleet, receivedAt: machine.pairedAt },
  });

  const runs = yield* SubscriptionRef.make<RunsSnapshot>({
    activeBatches: [],
    active: [],
    latest: [],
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
    LiveRuns.toLayer(() => SubscriptionRef.changes(runs)),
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
      values: [{ ...defaultAuthSettings, tailscaleAvailable: false, icon: null }],
    });
  }

  return {
    play,
    session,
    hubState,
    runs,
    requests,
    write,
    settle: TestHost.settle.pipe(Effect.provide(context)),
    router: Context.get(context, Router.Router),
  };
});

const passwords = HtmlLocator.role("switch", { name: "Email and password" });
const setup = HtmlLocator.role("dialog", { name: "Turn on password sign-in" });

test(
  "switching from a signed-in admin to open access leaves Authentication and its open dialog",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session } = yield* dashboard(AppRoute.Authentication(), signedIn("admin"));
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
  "a viewer who cannot administer sign-in leaves Authentication and its open dialog",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session } = yield* dashboard(AppRoute.Authentication(), signedIn("admin"));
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
      const { play, hubState } = yield* dashboard(AppRoute.Users(), signedIn("admin"));
      yield* play.click(HtmlLocator.role("button", { name: "Add user" }));
      yield* play.expect(HtmlLocator.role("dialog")).toHaveCount(1);
      yield* SubscriptionRef.update(hubState, (hub) => ({ ...hub, status: "Outdated" as const }));
      yield* play.expect(HtmlLocator.role("button", { name: "Reload" })).toExist();
      assert(play.root.query(HtmlLocator.role("dialog", { name: "Add a user" })));
    }),
  ),
);

const batch: ActionBatch = {
  id: BatchId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  kind: "Fetch",
  scope: { _tag: "Group", groupName: "Homelab", repositories: 3 },
  requestedAt: machine.pairedAt,
  finishedAt: null,
  counts: {
    Queued: 0,
    Running: 3,
    Succeeded: 0,
    Failed: 0,
    Skipped: 0,
    Cancelled: 0,
    Interrupted: 0,
    MachineOffline: 0,
  },
  machineNames: ["Studio"],
  requestedBy: { userId: admin.id, name: "Ada" },
};

const result = HtmlLocator.role("dialog", { name: "Fetch every repository in Homelab" });

const slowFetch = Effect.fnUntraced(function* (
  started: Partial<ActionBatch> = {},
  {
    from = AppRoute.Repositories(),
    batches = [batch.id],
  }: { readonly from?: AppRoute; readonly batches?: ReadonlyArray<BatchId> } = {},
) {
  const app = yield* dashboard(from, signedIn("admin"));
  const active = { ...batch, ...started };

  yield* SubscriptionRef.update(app.runs, (r) => ({
    ...r,
    activeBatches: batches.map((id) => ({ ...active, id })),
  }));

  yield* app.settle;

  const finish = Effect.fnUntraced(function* (counts: Partial<ActionBatch["counts"]>) {
    yield* SubscriptionRef.update(app.runs, (r) => ({ ...r, activeBatches: [] }));
    yield* app.settle;

    const reads = (yield* Queue.clear(app.requests)).filter(({ tag }) => tag === "WatchBatch");

    for (const [index, { id }] of reads.entries()) {
      yield* app.write({
        _tag: "Chunk",
        clientId: 0,
        requestId: id,
        values: [
          {
            batch: {
              ...active,
              id: batches[index] ?? batch.id,
              finishedAt: active.requestedAt,
              counts: { ...active.counts, Running: 0, ...counts },
            },
            runs: [],
          },
        ],
      });
    }

    yield* app.settle;
  });

  return { ...app, finish };
});

test(
  "a failure stays after its author has left the page, until they open the details",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, router, settle, finish } = yield* slowFetch();
      yield* router.navigate(AppRoute.Account.href());
      yield* settle;
      yield* finish({ Succeeded: 2, Failed: 1 });
      yield* play.expect(result).toExist();
      yield* TestClock.adjust("1 hour");
      yield* play.expect(result).toExist();

      yield* router.navigate(AppRoute.AuditLog.href({ search: { batch: batch.id } }));
      yield* settle;
      assert.equal(play.root.get(result).attrs?.["data-ending-style"], "");
    }),
  ),
);

test(
  "a success leaves by itself",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, router, settle, finish } = yield* slowFetch();
      yield* router.navigate(AppRoute.Account.href());
      yield* settle;
      yield* finish({ Succeeded: 3 });
      yield* play.expect(result).toExist();
      yield* TestClock.adjust("10 seconds");
      assert.equal(play.root.get(result).attrs?.["data-ending-style"], "");
    }),
  ),
);

const panel = (shown: { readonly path?: string; readonly tab?: "about" } = {}) =>
  AppRoute.Repositories({ search: { repo: repository.key, machine: machine.id, ...shown } });

const onCheckout: Partial<ActionBatch> = {
  kind: "Pull",
  scope: {
    _tag: "Checkout",
    machineName: "Studio",
    repositoryName: repository.label,
    path: checkout.path,
  },
};

const anyResult = HtmlLocator.role("button", { name: "Dismiss" });

for (const { who, started, from, to, shown } of [
  {
    who: "someone whose panel still shows the checkout",
    started: onCheckout,
    from: panel(),
    to: panel(),
    shown: false,
  },
  {
    who: "someone who opened another checkout",
    started: onCheckout,
    from: panel(),
    to: panel({ path: "/somewhere/else" }),
    shown: true,
  },
  {
    who: "someone who opened the panel's About tab",
    started: onCheckout,
    from: panel(),
    to: panel({ tab: "about" }),
    shown: true,
  },
  {
    who: "someone who stayed on Repos, which only shows running work",
    started: {},
    from: AppRoute.Repositories(),
    to: AppRoute.Repositories(),
    shown: true,
  },
  {
    who: "someone who fetched a group beside an open panel",
    started: {},
    from: panel(),
    to: panel(),
    shown: true,
  },
]) {
  test(
    `a result ${shown ? "reaches" : "isn't repeated to"} ${who}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, router, settle, finish } = yield* slowFetch(started, { from });
        yield* router.navigate(AppRoute.print(to));
        yield* settle;
        yield* finish({ Failed: 1 });
        assert.equal(play.root.query(anyResult) !== undefined, shown);
      }),
    ),
  );
}

test(
  "every failure can be reached when several arrive together",
  testEffect(() =>
    Effect.gen(function* () {
      const batches = Array.from({ length: 5 }, () => BatchId.make(crypto.randomUUID()));
      const { play, finish } = yield* slowFetch({}, { batches });
      yield* finish({ Failed: 3 });
      yield* play.expect(result).toHaveCount(5);
      assert.equal(play.root.query(Locator.and(result, Locator.attr("inert", ""))), undefined);
    }),
  ),
);

test(
  "opening Settings from the navigation keeps the results on their way and already shown",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, router, settle, finish } = yield* slowFetch();
      const link = play.root.get(HtmlLocator.role("link", { name: "Settings" }));
      const openSettings = router.navigate(String(link.attrs?.href)).pipe(Effect.andThen(settle));

      yield* openSettings;
      yield* finish({ Failed: 3 });
      yield* play.expect(result).toExist();

      yield* router.navigate(AppRoute.Account.href());
      yield* settle;
      yield* openSettings;
      assert.equal(play.root.get(result).attrs?.["data-ending-style"], undefined);
    }),
  ),
);

for (const { where, route, shown } of [
  { where: "Running, which drops it", route: AppRoute.Running({ search: {} }), shown: true },
  {
    where: "a filtered audit log, which may leave it out",
    route: AppRoute.AuditLog({ search: { outcomes: ["Cancelled"] } }),
    shown: true,
  },
  {
    where: "the audit log, which lists it",
    route: AppRoute.AuditLog({ search: {} }),
    shown: false,
  },
]) {
  test(
    `a result ${shown ? "reaches" : "isn't repeated to"} someone on ${where}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, router, settle, finish } = yield* slowFetch();
        yield* router.navigate(AppRoute.print(route));
        yield* settle;
        yield* finish({ Failed: 3 });
        assert.equal(play.root.query(result) !== undefined, shown);
      }),
    ),
  );
}

for (const [who, requestedBy] of [
  ["another person", { userId: UserId.make(crypto.randomUUID()), name: "Grace" }],
  ["the person's own agent", { userId: admin.id, name: "Ada", viaClient: true }],
] as const) {
  test(
    `an action started by ${who} isn't reported`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, router, settle, finish } = yield* slowFetch({ requestedBy });
        yield* router.navigate(AppRoute.Account.href());
        yield* settle;
        yield* finish({ Failed: 3 });
        assert.equal(play.root.query(result), undefined);
      }),
    ),
  );
}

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
