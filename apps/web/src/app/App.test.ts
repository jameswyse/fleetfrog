import {
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  MutableRef,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { IsResultShown, rememberResult, resultAttribute } from "#/features/actions/shownResult.ts";
import {
  checkout,
  featureCheckout,
  fleet,
  machine,
  repository,
} from "#/features/actions/testActionTargets.ts";
import { LiveAlerts } from "#/features/alerts/liveAlerts.ts";
import { saveFolder } from "#/features/fleet/CreateFolder.ts";
import { FileUpload } from "#/features/library/adding/FileUpload.ts";
import { SaveText } from "#/features/library/editing/SaveText.ts";
import { TaskTicks } from "#/features/library/editing/TaskTicks.ts";
import {
  CurrentPreferences,
  LoadedPreferences,
  PreferencesService,
} from "#/features/preferences/PreferencesService.ts";
import {
  CurrentLayout,
  RepositoryLayoutService,
} from "#/features/repositories/RepositoryLayoutService.ts";
import { smallScreen } from "#/features/shell/AppShell.ts";
import { DashboardVersion } from "#/rpc/DashboardVersion.ts";
import { Hub, LiveFleet, LiveRuns, type HubState, MachineIcons } from "#/rpc/Hub.ts";
import { LateFailureListener } from "#/rpc/lateFailures.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { ServedDashboard } from "#/rpc/ServedDashboard.ts";
import { CurrentSession, SessionService, type SessionState } from "#/rpc/SessionService.ts";
import { admin, testDashboard } from "#/rpc/testDashboard.ts";
import { NothingToRun } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  BatchId,
  RunId,
  type ActionBatch,
  type ActionRun,
  type RunsSnapshot,
} from "@fleetfrog/protocol/domain/activity";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { changePreferences, defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { defaultAuthSettings, UserId, type Role } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { App } from "./App.ts";
import { AppRoute, routing } from "./routes.ts";

import type { RpcMessage } from "effect/rpc";

import type { FolderOutcome } from "@fleetfrog/protocol/domain/fleet";
import type { ReadingRange } from "@fleetfrog/protocol/domain/machineReading";
import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

const open = { preferences: defaultPreferences, repositoryLayout: unsavedRepositoryLayout };

function signedIn(role: Role, id = admin.id) {
  return {
    ...open,
    _tag: "SignedIn" as const,
    methods: { passwords: true, provider: null, tailscale: null },
    user: { ...admin, id, role },
  } satisfies SessionState;
}

const dashboard = Effect.fnUntraced(function* (
  route: AppRoute,
  viewer: SessionState = { ...open, _tag: "Open" },
  remembered: { readonly owner: string; readonly preferences: Preferences } = {
    owner: viewer._tag === "SignedIn" ? viewer.user.id : "open",
    preferences: defaultPreferences,
  },
) {
  const preferences = yield* SubscriptionRef.make(remembered);
  const session = yield* SubscriptionRef.make(viewer);
  const refreshed = yield* SubscriptionRef.make<SessionState | null>(null);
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

  let isOnPage = (_: Locator.Locator) => false;

  const services = Layer.mergeAll(
    Layer.succeed(IsResultShown, (id) => isOnPage(Locator.attr(resultAttribute, id))),
    Router.memory({ ...routing, url: AppRoute.print(route) }),
    Layer.mock(OwnerClient, {}),
    FetchHttpClient.layer,
    Layer.mock(SessionService, {
      current: SubscriptionRef.get(session),
      refresh: () =>
        SubscriptionRef.get(refreshed).pipe(
          Effect.flatMap((latest) =>
            latest === null ? Effect.void : SubscriptionRef.set(session, latest),
          ),
          Effect.as({ hubAway: false }),
        ),
      replaceUser: (user) =>
        SubscriptionRef.update(session, (s) => (s._tag === "SignedIn" ? { ...s, user } : s)),
    }),
    Layer.mock(PreferencesService, {
      change: (patch) =>
        SubscriptionRef.update(preferences, (before) => ({
          ...before,
          preferences: changePreferences(before.preferences, patch),
        })),
    }),
    Layer.mock(RepositoryLayoutService, {}),
    Layer.mock(Hub, {
      ...hub,
      fleet: SubscriptionRef.changes(hubState),
      runs: SubscriptionRef.changes(runs),
    }),
    CurrentSession.toLayer(() => SubscriptionRef.changes(session)),
    CurrentPreferences.toLayer(() => Stream.make(defaultPreferences)),
    LoadedPreferences.toLayer(() => SubscriptionRef.changes(preferences)),
    LiveFleet.toLayer(() => SubscriptionRef.changes(hubState)),
    LiveAlerts.toLayer(() => Stream.make([])),
    MachineIcons.toLayer(() => Stream.never),
    LiveRuns.toLayer(() => SubscriptionRef.changes(runs)),
    DashboardVersion.toLayer(() => Stream.never),
    Layer.mock(ServedDashboard, {}),
    FileUpload.layer,
    Layer.mock(SaveText, {}),
    Layer.mock(TaskTicks, {}),
    CurrentLayout.toLayer(() =>
      Stream.make(unsavedRepositoryLayout.layout).pipe(Stream.concat(Stream.never)),
    ),
  ).pipe(Layer.provideMerge(TestHost.layer()));

  const context = yield* Layer.build(services);
  const play = yield* HtmlPlay.make(App, { route, hash: "" }).pipe(Effect.provide(context));
  isOnPage = (locator) => play.root.query(locator) !== undefined;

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
    refreshed,
    preferences,
    hubState,
    runs,
    requests,
    write,
    hub,
    settle: TestHost.settle.pipe(Effect.provide(context)),
    setVisible: (visible: boolean) =>
      TestHost.setVisible(visible).pipe(Effect.andThen(TestHost.settle), Effect.provide(context)),
    router: Context.get(context, Router.Router),
  };
});

const passwords = HtmlLocator.role("switch", { name: "Email and password" });
const setup = HtmlLocator.role("dialog", { name: "Turn on password sign-in" });

test(
  "mobile sign-in asks about notifications only when both the hub and app support them",
  testEffect(() =>
    Effect.gen(function* () {
      const search = { challenge: "a".repeat(43), state: "b".repeat(43) };
      const route = AppRoute.MobileSignIn({ search: { ...search, notifications: "1" } });
      const { play, session, router } = yield* dashboard(route, signedIn("admin"));
      const checkbox = HtmlLocator.role("checkbox");
      yield* play.expect(HtmlLocator.role("button", { name: "Connect app" })).toExist();
      assert.equal(play.root.query(checkbox), undefined);
      yield* SubscriptionRef.set(session, { ...signedIn("admin"), mobileNotifications: true });
      yield* play.expect(checkbox).toExist();
      yield* router.navigate(AppRoute.MobileSignIn.href({ search }));
      yield* play.expect(checkbox).toBeAbsent();
    }),
  ),
);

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
      assert(play.root.query(Locator.text("Only admins can open that page.")));
    }),
  ),
);

test(
  "the notice about an admin's page stays where it leads and goes when they open something",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, router, settle } = yield* dashboard(AppRoute.Users(), signedIn("user"));
      const refusal = Locator.text("Only admins can open that page.");
      const closing = Locator.attr("data-ending-style", "");
      const visit = (address: string) => router.navigate(address).pipe(Effect.andThen(settle));
      yield* settle;
      assert.equal(router.location().url, "/repos/local-work");
      yield* play.expect(refusal).toExist();
      yield* play.expect(closing).toBeAbsent();
      yield* visit("/repos?repo=github.com/orchard/pond");
      yield* play.expect(closing).toExist();
      yield* visit(AppRoute.Users.href());
      yield* play.expect(refusal).toExist();
      assert.equal(play.root.query(closing), undefined);
    }),
  ),
);

test(
  "only admins can open the Repos Archive and Trash",
  testEffect(() =>
    Effect.gen(function* () {
      for (const route of [AppRoute.Archive(), AppRoute.RepositoryTrash()]) {
        const user = yield* dashboard(route, signedIn("user"));
        yield* user.settle;
        assert.equal(user.router.location().url, "/repos/local-work");
        assert(user.play.root.query(Locator.text("Only admins can open that page.")));
        const administrator = yield* dashboard(route, signedIn("admin"));
        yield* administrator.settle;
        assert.equal(administrator.router.location().url, AppRoute.print(route));
      }
    }),
  ),
);

test(
  "someone whose session ends is told so on the sign-in page, which returns them to where they were",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session, router } = yield* dashboard(AppRoute.Account(), signedIn("user"));
      const methods = { passwords: true, provider: null, tailscale: null };
      const ended = Locator.text("Your session ended");

      yield* SubscriptionRef.set(session, { _tag: "SignedOut", methods, sessionEnded: true });
      yield* play.expect(ended).toExist();
      assert.equal(router.location().url, "/login?redirect=%2Faccount");

      yield* SubscriptionRef.set(session, signedIn("user"));
      yield* play.expect(HtmlLocator.role("heading", { name: "Profile" })).toExist();
      assert.equal(play.root.query(ended), undefined);

      yield* SubscriptionRef.set(session, { _tag: "SignedOut", methods });
      yield* play.expect(HtmlLocator.role("button", { name: "Sign in" })).toExist();
      assert.equal(play.root.query(ended), undefined);
    }),
  ),
);

test(
  "Profile shows the sign-in provider that is on when someone opens it or returns to it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, router, refreshed, setVisible } = yield* dashboard(
        AppRoute.Repositories(),
        signedIn("user"),
      );

      const linked = HtmlLocator.role("heading", { name: "Linked accounts" });

      yield* SubscriptionRef.set(refreshed, {
        ...signedIn("user"),
        methods: { passwords: true, provider: { name: "Pond ID", icon: null }, tailscale: null },
      });
      yield* router.navigate(AppRoute.Account.href());
      yield* play.expect(linked).toExist();
      assert(play.root.query(HtmlLocator.role("button", { name: "Link again… Pond ID" })));

      yield* SubscriptionRef.set(refreshed, signedIn("user"));
      yield* setVisible(false);
      yield* setVisible(true);
      yield* play.expect(linked).toBeAbsent();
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
      const { play, session, preferences } = yield* dashboard(AppRoute.Pair());
      yield* SubscriptionRef.set(preferences, { owner: admin.id, preferences: defaultPreferences });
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
  "a machine waits for its viewer's chart options, then keeps them when another tab chooses others",
  testEffect(() =>
    Effect.gen(function* () {
      const charting = (range: ReadingRange, owner = "open") => ({
        owner,
        preferences: { ...defaultPreferences, machine: { range } },
      });

      const address = `/fleet/${machine.id}`;

      const { hubState, preferences, requests, router, settle } = yield* dashboard(
        AppRoute.Machine({ params: { machineId: machine.id } }),
        undefined,
        charting("week", "someone-else"),
      );

      const chartsRead = Effect.map(Queue.clear(requests), (sent) =>
        sent.filter(({ tag }) => tag === "ReadMachineReadings").map(({ payload }) => payload),
      );

      const chartOf = (range: ReadingRange) => ({ machineId: machine.id, range });

      const measured = {
        ...machine,
        usage: {
          cpuUsedShare: 0.42,
          memoryUsedBytes: null,
          disks: [],
          loadAverage: [1, 2, 3] as const,
          sampledAt: machine.pairedAt,
        },
      };

      yield* SubscriptionRef.update(hubState, (hub) => ({
        ...hub,
        snapshot: { fleet: { ...fleet, machines: [measured] }, receivedAt: machine.pairedAt },
      }));
      yield* settle;
      assert.deepEqual(yield* chartsRead, []);
      assert.equal(router.location().url, address);

      yield* SubscriptionRef.set(preferences, charting("day"));
      yield* settle;
      assert.deepEqual(yield* chartsRead, [chartOf("day")]);
      assert.equal(router.location().url, `${address}?range=day`);

      yield* SubscriptionRef.set(preferences, charting("week"));
      yield* settle;
      assert.deepEqual(yield* chartsRead, []);
      assert.equal(router.location().url, `${address}?range=day`);

      yield* router.navigate(`${address}?metric=memory`);
      yield* settle;
      assert.deepEqual(yield* chartsRead, [chartOf("hour")]);
      assert.equal(router.location().url, `${address}?metric=memory`);

      yield* router.navigate(address);
      yield* settle;
      assert.deepEqual(yield* chartsRead, [chartOf("week")]);

      yield* router.back;
      yield* router.back;
      yield* settle;
      assert.equal(router.location().url, `${address}?range=day`);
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
      assert.equal((yield* Queue.take(requests)).tag, "WatchGithubLogin");
      assert.equal((yield* Queue.take(requests)).tag, "ListConnectedDevices");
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
const anyResult = HtmlLocator.role("button", { name: "Dismiss" });

const slowFetch = Effect.fnUntraced(function* (
  started: Partial<ActionBatch> = {},
  {
    from = AppRoute.Repositories(),
    batches = [batch.id],
    actions = [],
  }: {
    readonly from?: AppRoute;
    readonly batches?: ReadonlyArray<BatchId>;
    readonly actions?: ReadonlyArray<ActionRun>;
  } = {},
) {
  const app = yield* dashboard(from, signedIn("admin"));
  const active = { ...batch, ...started };

  yield* SubscriptionRef.update(app.runs, (r) => ({
    ...r,
    activeBatches: batches.map((id) => ({ ...active, id })),
  }));

  yield* app.settle;

  let openReads: ReadonlyArray<RpcMessage.RequestId> = [];

  const answerReads = Effect.fnUntraced(function* (
    counts: Partial<ActionBatch["counts"]>,
    finishedAt: ActionBatch["finishedAt"] = active.requestedAt,
  ) {
    const reads = (yield* Queue.clear(app.requests)).filter(({ tag }) => tag === "WatchBatch");

    openReads = reads.length === 0 ? openReads : reads.map(({ id }) => id);

    for (const [index, id] of openReads.entries()) {
      yield* app.write({
        _tag: "Chunk",
        clientId: 0,
        requestId: id,
        values: [
          {
            batch: {
              ...active,
              id: batches[index] ?? batch.id,
              finishedAt,
              counts: { ...active.counts, Running: 0, ...counts },
            },
            runs: actions.map((run) => ({ run, output: [] })),
          },
        ],
      });
    }

    yield* app.settle;
  });

  const leaveRunning = SubscriptionRef.update(app.runs, (r) => ({
    ...r,
    activeBatches: [],
    latest: actions,
  })).pipe(Effect.andThen(app.settle));

  const finish = (counts: Partial<ActionBatch["counts"]>) =>
    leaveRunning.pipe(Effect.andThen(answerReads(counts)));

  return { ...app, answerReads, finish };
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

test(
  "a result seen in a review that has since closed isn't repeated",
  testEffect(() =>
    Effect.gen(function* () {
      const seen = BatchId.make("dddddddd-0000-4000-8000-000000000000");
      yield* rememberResult.make({ batchId: seen }).effect;
      const { play, finish } = yield* slowFetch({}, { batches: [seen] });
      yield* finish({ Succeeded: 2, Failed: 1 });
      assert.equal(play.root.query(result), undefined);
    }),
  ),
);

test(
  "a small screen shows two results at once and keeps every failure until it is dismissed",
  testEffect(() =>
    Effect.gen(function* () {
      const batches = ["1", "2", "3", "4"].map((digit) =>
        BatchId.make(`${digit.repeat(8)}-0000-4000-8000-000000000000`),
      );

      const { play, finish, settle } = yield* slowFetch({}, { batches });
      const failures = Locator.attr("role", "dialog");
      const waiting = Locator.and(failures, Locator.attr("data-limited", ""));
      const closing = Locator.and(failures, Locator.attr("data-ending-style", ""));
      yield* finish({ Failed: 3 });
      yield* play.expect(failures).toHaveCount(4);
      yield* play.expect(waiting).toBeAbsent();

      yield* TestMediaQueries.set(smallScreen, true);
      yield* play.expect(waiting).toHaveCount(2);
      yield* play.expect(Locator.text("2 older notifications")).toExist();

      yield* TestClock.adjust("1 hour");
      yield* play.expect(failures).toHaveCount(4);
      yield* play.click(
        Locator.make("the newest result's Dismiss", (root) => anyResult.all(root).slice(0, 1)),
      );
      yield* settle;
      yield* play.expect(closing).toHaveCount(1);
      yield* play.expect(waiting).toHaveCount(1);
      assert(play.root.query(Locator.text("1 older notification")));
    }).pipe(Effect.provide(TestMediaQueries.layer)),
  ),
);

test(
  "a failure that happens again is shown in front of newer ones on a small screen",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, settle } = yield* dashboard(AppRoute.Repositories(), signedIn("admin"));
      yield* TestMediaQueries.set(smallScreen, true);
      yield* settle;
      const listener = MutableRef.get(yield* LateFailureListener);
      assert(listener);

      for (const task of ["save notes", "rename studio", "hide shop", "save notes"]) {
        yield* listener.report({ task, page: "/repos", problem: { _tag: "Unconfirmed" } });
        yield* settle;
      }

      const failures = Locator.attr("role", "dialog");
      yield* play.expect(failures).toHaveCount(3);
      const waiting = Locator.and(failures, Locator.attr("data-limited", ""));
      yield* play.expect(waiting).toHaveCount(1);
      yield* play.expect(waiting).toHaveText(/rename studio/);
      assert(play.root.query(Locator.text("1 older notification")));
    }).pipe(Effect.provide(TestMediaQueries.layer)),
  ),
);

const mini = {
  ...machine,
  id: MachineId.make("cccccccc-0000-4000-8000-000000000000"),
  customName: "mini",
};

const origin = "https://github.com/acme/shop";

const cloneable = {
  ...repository,
  checkouts: repository.checkouts.map((entry) => ({
    ...entry,
    checkout: { ...entry.checkout, originUrl: origin },
  })),
};

const failed = (
  target: Pick<ActionRun, "path" | "request"> & { readonly machineId?: MachineId },
): ActionRun => ({
  id: RunId.make(crypto.randomUUID()),
  batchId: batch.id,
  machineId: machine.id,
  machineName: "studio",
  repositoryKey: repository.key,
  repositoryName: repository.name,
  state: {
    _tag: "Finished",
    startedAt: machine.pairedAt,
    finishedAt: machine.pairedAt,
    outcome: { _tag: "Failed", message: "Access denied" },
  },
  ...target,
});

const pullOf = (path: string) =>
  failed({ path, request: { _tag: "Pull", path, repositoryKey: repository.key } });

const cloneToMini = failed({
  machineId: mini.id,
  path: "/work/shop",
  request: {
    _tag: "Clone",
    url: origin,
    destination: "/work/shop",
  },
});

const panel = (shown: { readonly machine?: MachineId; readonly tab?: "about" } = {}) =>
  AppRoute.Repositories({ search: { repo: repository.key, machine: machine.id, ...shown } });

for (const { who, actions, on, reported } of [
  {
    who: "someone whose panel shows the checkout it ran in",
    actions: [pullOf(checkout.path)],
    on: panel(),
    reported: true,
  },
  {
    who: "someone whose panel shows why the clone failed",
    actions: [cloneToMini],
    on: panel({ machine: mini.id }),
    reported: false,
  },
  {
    who: "someone who opened the panel's About tab",
    actions: [pullOf(checkout.path)],
    on: panel({ tab: "about" }),
    reported: true,
  },
  {
    who: "someone whose panel shows another worktree",
    actions: [pullOf(featureCheckout.path)],
    on: panel(),
    reported: true,
  },
  {
    who: "someone whose panel shows another machine",
    actions: [cloneToMini],
    on: panel(),
    reported: true,
  },
  {
    who: "someone whose panel shows only one of the repositories",
    actions: [pullOf(checkout.path), pullOf(featureCheckout.path)],
    on: panel(),
    reported: true,
  },
  {
    who: "someone who stayed on Repos, which only shows running work",
    actions: [pullOf(checkout.path)],
    on: AppRoute.Repositories(),
    reported: true,
  },
]) {
  test(
    `a result ${reported ? "reaches" : "isn't repeated to"} ${who}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, hubState, settle, finish } = yield* slowFetch({}, { from: on, actions });

        yield* SubscriptionRef.update(hubState, (hub) => ({
          ...hub,
          snapshot: {
            fleet: { ...fleet, machines: [machine, mini], repositories: [cloneable] },
            receivedAt: machine.pairedAt,
          },
        }));

        yield* settle;
        yield* finish({ Failed: actions.length });
        assert.equal(play.root.query(anyResult) !== undefined, reported);
        assert.equal(
          play.root.query(Locator.text("Failed: Access denied")) !== undefined,
          reported && actions.length === 1,
        );
      }),
    ),
  );
}

type Writer = Pick<Hub["Service"], "startBatch" | "write">;

const fetchAll = (hub: Writer) =>
  hub.startBatch({ _tag: "Fetch", scope: { _tag: "All" } }, "fetch");

const lateRequest = Effect.fnUntraced(function* <A, E>(
  exit: Exit.Exit<FolderOutcome, NothingToRun | StorageUnavailable>,
  request: (hub: Writer) => Effect.Effect<A, E>,
) {
  const app = yield* slowFetch({}, { batches: [] });
  yield* Queue.clear(app.requests);

  const starting = yield* request(app.hub).pipe(Effect.forkChild);
  const { id } = yield* Queue.take(app.requests);
  yield* Fiber.interrupt(starting);

  return {
    ...app,
    answer: app
      .write({ _tag: "Exit", clientId: 0, requestId: id, exit })
      .pipe(Effect.andThen(app.settle)),
  };
});

const refusedFetch = Locator.text("Couldn't fetch");

test(
  "a refusal that arrives after its page closes says what failed, why, and where",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, router, settle, answer } = yield* lateRequest(
        Exit.fail(new NothingToRun()),
        fetchAll,
      );

      const link = HtmlLocator.role("link", { name: "Open Repos" });
      yield* answer;
      yield* play.expect(refusedFetch).toHaveCount(1);
      yield* play
        .expect(
          Locator.text("There's nothing to run. The checkouts may have moved since the last scan."),
        )
        .toExist();
      assert.equal(play.root.query(link), undefined);

      yield* router.navigate(AppRoute.Account.href());
      yield* settle;
      yield* play.expect(link).toHaveAttribute("href", AppRoute.LocalWork.href());
      yield* TestClock.adjust("1 minute");
      yield* play.expect(refusedFetch).toHaveCount(1);
    }),
  ),
);

test(
  "a request that loses its answer after its page closes isn't reported as refused",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answer } = yield* lateRequest(Exit.fail(new StorageUnavailable()), fetchAll);
      yield* answer;
      yield* play.expect(Locator.text("Couldn't confirm the request to fetch")).toExist();
      assert.equal(play.root.query(refusedFetch), undefined);
    }),
  ),
);

test(
  "a late save with no name of its own says which page it was on",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answer } = yield* lateRequest(Exit.fail(new StorageUnavailable()), (hub) =>
        hub.write((client) => client.Refresh({ target: { _tag: "All" } })),
      );

      const title = Locator.text("Couldn't confirm the request to save a change on the Repos page");

      yield* answer;
      yield* play.expect(title).toExist();
      assert(play.root.query(title));
    }),
  ),
);

test(
  "a folder that the machine can't create after its page closes is reported with the reason",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answer } = yield* lateRequest(
        Exit.succeed({ _tag: "Failed", message: "The disk is read-only." }),
        (hub) =>
          saveFolder(hub, machine.id, () => Effect.void, { path: "~/Archive", attempt: 1 }).pipe(
            Stream.runDrain,
          ),
      );

      yield* answer;
      yield* play.expect(Locator.text("Couldn't set up the folder")).toExist();
      yield* play.expect(Locator.text("The disk is read-only.")).toExist();
      assert(play.root.query(Locator.text("The disk is read-only.")));
    }),
  ),
);

test(
  "a late refusal isn't shown to the next person who signs in",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, session, settle, answer } = yield* lateRequest(
        Exit.fail(new NothingToRun()),
        fetchAll,
      );

      yield* SubscriptionRef.set(session, signedIn("admin", UserId.make(crypto.randomUUID())));

      yield* settle;
      yield* answer;
      assert.equal(play.root.query(refusedFetch), undefined);
    }),
  ),
);

const quickFetch = Effect.fnUntraced(function* ({
  leavesFirst = false,
}: { readonly leavesFirst?: boolean } = {}) {
  const app = yield* slowFetch({}, { batches: [] });
  yield* Queue.clear(app.requests);

  const starting = yield* app.hub
    .startBatch({ _tag: "Fetch", scope: { _tag: "All" } }, "fetch")
    .pipe(Effect.forkChild);

  const { id } = yield* Queue.take(app.requests);

  if (leavesFirst) {
    yield* Fiber.interrupt(starting);
  }

  yield* app.write({
    _tag: "Exit",
    clientId: 0,
    requestId: id,
    exit: Exit.succeed({ batchId: batch.id }),
  });

  yield* app.settle;

  return app;
});

for (const leavesFirst of [false, true]) {
  test(
    `an action that ends before it's seen running is reported to someone who ${leavesFirst ? "has left its page" : "is still on its page"}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, answerReads } = yield* quickFetch({ leavesFirst });
        yield* answerReads({ MachineOffline: 3 });
        assert(play.root.query(result));
      }),
    ),
  );
}

test(
  "a result waits until the whole action has finished",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerReads } = yield* quickFetch();
      yield* answerReads({ Running: 1, Failed: 2 }, null);
      assert.equal(play.root.query(result), undefined);

      yield* answerReads({ Succeeded: 1, Failed: 2 });
      assert(play.root.query(result));
    }),
  ),
);

test(
  "a dismissed result stays away when the list of running actions catches up",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, runs, settle, answerReads, finish } = yield* quickFetch();
      yield* answerReads({ Failed: 3 });
      yield* play.click(HtmlLocator.role("button", { name: "Dismiss" }));

      yield* SubscriptionRef.update(runs, (r) => ({ ...r, activeBatches: [batch] }));
      yield* settle;
      yield* finish({ Failed: 3 });
      assert.equal(play.root.get(result).attrs?.["data-ending-style"], "");
    }),
  ),
);

test(
  "someone who cancels an action is told when it has stopped",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, finish } = yield* slowFetch();
      yield* finish({ Cancelled: 3 });
      assert(play.root.query(result));
      yield* TestClock.adjust("10 seconds");
      assert.equal(play.root.get(result).attrs?.["data-ending-style"], "");
    }),
  ),
);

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

test(
  "a result reaches someone on Running, which drops the action when it ends",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, finish } = yield* slowFetch({}, { from: AppRoute.Running({ search: {} }) });
      yield* finish({ Failed: 3 });
      assert(play.root.query(result));
    }),
  ),
);

for (const listed of [true, false]) {
  test(
    `a result ${listed ? "isn't repeated to someone whose audit log lists it" : "reaches someone whose audit log leaves it out"}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, requests, write, settle, finish } = yield* slowFetch(
          {},
          { from: AppRoute.AuditLog({ search: { outcomes: ["Failed"] } }) },
        );

        const activity = (yield* Queue.clear(requests)).find(({ tag }) => tag === "WatchActivity");
        assert(activity);

        yield* write({
          _tag: "Chunk",
          clientId: 0,
          requestId: activity.id,
          values: [{ entries: listed ? [{ _tag: "Batch", batch }] : [], hasMore: false }],
        });

        yield* settle;
        yield* finish({ Failed: 3 });
        assert.equal(play.root.query(result) === undefined, listed);
      }),
    ),
  );
}

const otherRequesters = [
  ["another person", { userId: UserId.make(crypto.randomUUID()), name: "Grace" }],
  ["the person's own agent", { userId: admin.id, name: "Ada", viaClient: true }],
] as const;

for (const [who, requestedBy] of otherRequesters) {
  for (const batches of [[batch.id], []]) {
    test(
      `${batches.length > 0 ? "an" : "a quick"} action started by ${who} isn't reported`,
      testEffect(() =>
        Effect.gen(function* () {
          const { play, router, settle, finish } = yield* slowFetch(
            { requestedBy },
            { batches, actions: [pullOf(checkout.path)] },
          );

          yield* router.navigate(AppRoute.Account.href());
          yield* settle;
          yield* finish({ Failed: 3 });
          assert.equal(play.root.query(result), undefined);
        }),
      ),
    );
  }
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

test(
  "Local work distinguishes folders, requests the signed-in account and clears sessions on disconnect",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, requests, write, settle, hubState } = yield* dashboard(
        AppRoute.LocalWork(),
        signedIn("user"),
      );

      yield* settle;
      const request = (yield* Queue.takeAll(requests)).find(({ tag }) => tag === "WatchLocalWork");
      assert(request);
      assert.equal(request.headers["x-fleetfrog-owner"], admin.id);
      const title = "Review the seedlings";

      const row = {
        repository: repository.key,
        label: "Pond",
        machine: machine.id,
        kind: "checkout" as const,
        changes: 1,
        ahead: 0,
        stashes: 0,
        upstream: null,
        lastSession: null,
      };

      yield* write({
        _tag: "Chunk",
        requestId: request.id,
        clientId: 0,
        values: [
          {
            rows: [
              {
                ...row,
                path: "/trees/one",
                workedAt: machine.pairedAt,
                branch: null,
                lastSession: {
                  session: SessionId.make(crypto.randomUUID()),
                  title,
                  tool: "codex",
                  activeAt: machine.pairedAt,
                },
              },
              { ...row, path: "/trees/two", branch: null },
              { ...row, path: "/east", branch: "main", duplicateBranch: true },
              { ...row, path: "/west", branch: "main", duplicateBranch: true },
              { ...row, path: "/south", branch: "Stashes" },
              {
                ...row,
                path: "/east",
                kind: "stashes",
                branch: null,
                changes: 0,
                stashes: 1,
                workedAt: machine.pairedAt,
              },
            ],
            warnings: [],
            counts: {
              all: 6,
              changes: 5,
              push: 0,
              stashes: 1,
              cleanup: 0,
              untracked: 0,
              hidden: 0,
            },
          },
        ],
      });
      yield* settle;
      assert(play.root.query(Locator.text(title)));
      assert(play.root.query(Locator.text("/trees/one")));
      assert(play.root.query(Locator.text("Edited ")));
      assert(play.root.query(Locator.text("Stashed ")));
      assert(play.root.query(Locator.text("/trees/two")));
      assert(
        play.root.query(
          HtmlLocator.role("link", { name: /^Pond, Detached HEAD, .*, \/trees\/one$/ }),
        ),
      );
      assert(
        play.root.query(
          HtmlLocator.role("link", { name: /^Pond, Detached HEAD, .*, \/trees\/two$/ }),
        ),
      );
      assert(play.root.query(Locator.text("/east")));
      assert(play.root.query(Locator.text("/west")));
      assert(play.root.query(HtmlLocator.role("link", { name: /^Pond, main, .*, \/east$/ })));
      assert(play.root.query(HtmlLocator.role("link", { name: /^Pond, main, .*, \/west$/ })));
      assert.equal(play.root.query(Locator.text("/south")), undefined);
      assert(play.root.query(HtmlLocator.role("link", { name: /^Pond, Stashes, [^,]+$/ })));
      assert(
        play.root.query(HtmlLocator.role("link", { name: /^Pond, Stashes in clone, [^,]+$/ })),
      );
      yield* SubscriptionRef.update(hubState, (state) => ({
        ...state,
        status: "Reconnecting" as const,
      }));
      yield* settle;
      assert.equal(play.root.query(Locator.text(title)), undefined);
    }),
  ),
);

test(
  "a Grid visit waits for the connection before saving the view from a loaded account",
  testEffect(() =>
    Effect.gen(function* () {
      const { preferences, hubState, router, settle } = yield* dashboard(AppRoute.Fleet());
      const connected = yield* SubscriptionRef.get(hubState);
      yield* SubscriptionRef.set(hubState, { status: "Connecting", snapshot: null });
      yield* router.navigate("/repos/grid");
      yield* settle;
      assert.equal(
        (yield* SubscriptionRef.get(preferences)).preferences.repositoryView,
        "local-work",
      );
      yield* router.navigate("/fleet");
      yield* settle;
      yield* SubscriptionRef.set(hubState, connected);
      yield* settle;
      yield* router.navigate("/repos");
      yield* settle;
      assert.equal(router.location().url, "/repos/grid");
    }),
  ),
);

test(
  "reconnecting keeps a newer Repos choice from a different tab",
  testEffect(() =>
    Effect.gen(function* () {
      const { preferences, hubState, router, settle } = yield* dashboard(AppRoute.RepositoryGrid());
      yield* settle;
      assert.equal((yield* SubscriptionRef.get(preferences)).preferences.repositoryView, "grid");
      yield* SubscriptionRef.set(preferences, { owner: "open", preferences: defaultPreferences });
      yield* settle;
      const connected = yield* SubscriptionRef.get(hubState);
      yield* SubscriptionRef.set(hubState, { ...connected, status: "Reconnecting" as const });
      yield* settle;
      yield* SubscriptionRef.set(hubState, connected);
      yield* settle;
      yield* router.navigate("/repos");
      yield* settle;
      assert.equal(router.location().url, "/repos/local-work");
    }),
  ),
);

test(
  "Repos uses a pending view when reopened before reconnecting",
  testEffect(() =>
    Effect.gen(function* () {
      const { hubState, router, settle } = yield* dashboard(AppRoute.Fleet());
      const connected = yield* SubscriptionRef.get(hubState);
      yield* SubscriptionRef.set(hubState, { status: "Connecting", snapshot: null });
      yield* router.navigate("/repos/grid");
      yield* settle;
      yield* router.navigate("/fleet");
      yield* settle;
      yield* router.navigate("/repos");
      yield* settle;
      assert.equal(router.location().url, "/repos/grid");
      yield* SubscriptionRef.set(hubState, connected);
      yield* settle;
      yield* router.navigate("/repos");
      yield* settle;
      assert.equal(router.location().url, "/repos/grid");
    }),
  ),
);

test(
  "opening Repos offline leaves a later choice from another tab intact",
  testEffect(() =>
    Effect.gen(function* () {
      const { hubState, preferences, router, settle } = yield* dashboard(AppRoute.Fleet());
      const connected = yield* SubscriptionRef.get(hubState);
      yield* SubscriptionRef.set(hubState, { status: "Connecting", snapshot: null });
      yield* router.navigate("/repos");
      yield* settle;
      assert.equal(router.location().url, "/repos/local-work");
      yield* SubscriptionRef.set(preferences, {
        owner: "open",
        preferences: { ...defaultPreferences, repositoryView: "grid" as const },
      });
      yield* settle;
      yield* SubscriptionRef.set(hubState, connected);
      yield* settle;
      yield* router.navigate("/repos");
      yield* settle;
      assert.equal(router.location().url, "/repos/grid");
    }),
  ),
);
