import {
  Context,
  DateTime,
  Effect,
  Exit,
  Layer,
  Predicate,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { Hub, LiveRuns, LiveFleet } from "#/rpc/Hub.ts";
import { admin as ada, testDashboard } from "#/rpc/testDashboard.ts";
import { activityLimit, activityPageSize } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  BatchId,
  RunId,
  type ActionBatch,
  type ActionRun,
  type RunsSnapshot,
} from "@fleetfrog/protocol/domain/activity";
import { GithubOwner } from "@fleetfrog/protocol/domain/github";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkout,
  featureCheckout,
  fleet,
  machine,
  repository,
} from "../../actions/testActionTargets.ts";
import { pressEscape } from "../../cleanup/testCleanupDialog.ts";
import { AuditLogFilters } from "./AuditLogFilters.ts";
import { AuditLogPage, FocusOlderEntry } from "./AuditLogPage.ts";
import { CancelButton } from "./CancelButton.ts";
import { describeActor, describeEvent } from "./eventCopy.ts";
import { RunningPage } from "./RunningPage.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { HubEvent, OwnerDetail } from "@fleetfrog/protocol/domain/hubEvent";

const at = DateTime.makeUnsafe(0);

const batch: ActionBatch = {
  id: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
  scope: { _tag: "Repository", repositoryName: repository.name },
  kind: "Fetch",
  requestedAt: at,
  finishedAt: null,
  requestedBy: null,
  machineNames: ["studio"],
  counts: {
    Queued: 0,
    Running: 1,
    Succeeded: 1,
    Failed: 0,
    Skipped: 0,
    Interrupted: 0,
    Cancelled: 0,
    MachineOffline: 0,
  },
};

const run: ActionRun = {
  id: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
  batchId: batch.id,
  machineId: machine.id,
  machineName: "studio",
  repositoryKey: repository.key,
  repositoryName: repository.name,
  path: checkout.path,
  request: { _tag: "Fetch", path: checkout.path },
  state: { _tag: "Running", startedAt: at, progress: "Fetching objects" },
};

const search = {
  machines: [machine.id],
  repositories: [repository.key],
  outcomes: ["Failed"],
} as const;

const history = AppRoute.AuditLog({ search });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const filtersButton = HtmlLocator.role("button", { name: /^Filter/ });

const openFilters = Effect.fnUntraced(function* (shown: Fleet) {
  const { hub } = yield* testDashboard;

  const context = yield* Layer.build(
    Layer.merge(Router.memory(routing), Layer.mock(Hub, hub)).pipe(
      Layer.provideMerge(TestHost.layer()),
    ),
  );

  const play = yield* HtmlPlay.make(AuditLogFilters, {
    route: history,
    fleet: shown,
    admin: false,
  }).pipe(Effect.provide(context));

  yield* play.click(filtersButton);

  return play;
});

test(
  "people who aren't admins aren't offered filters that would never find anything",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* openFilters(fleet);
      assert(!play.root.query(button("Person")));
      yield* play.click(button("Kind"));
      assert(play.root.query(button("Projects")));
      assert(!play.root.query(button("Accounts and sign-in")));
    }),
  ),
);

test(
  "admins read why the people they could filter by are missing",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const context = yield* Layer.build(
        Layer.merge(Router.memory(routing), Layer.mock(Hub, hub)).pipe(
          Layer.provideMerge(TestHost.layer()),
        ),
      );

      const play = yield* HtmlPlay.make(AuditLogFilters, {
        route: AppRoute.AuditLog(),
        fleet,
        admin: true,
      }).pipe(Effect.provide(context));

      const request = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play.click(filtersButton);
      yield* play.click(button("Person"));
      yield* play
        .expect(Locator.text("The hub couldn't access its data. Try again."))
        .toHaveCount(1);
      yield* play.click(button("Person, back to all filters"));
      assert(play.root.query(button("Kind")));
    }),
  ),
);

test(
  "the audit log offers admins archived repositories and lists a shared repository key only once",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const archived = {
        ...repository,
        key: RepositoryKey.make("remote:github.com/acme/store"),
        name: "store",
      };

      const route = AppRoute.AuditLog({ search: { repositories: [archived.key] } });

      const context = yield* Layer.build(
        Layer.merge(
          Router.memory({ ...routing, url: AppRoute.print(route) }),
          Layer.mock(Hub, hub),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      );

      const play = yield* HtmlPlay.make(AuditLogFilters, {
        route,
        fleet: { ...fleet, archive: [archived, repository] },
        admin: true,
      }).pipe(Effect.provide(context));

      const request = yield* Queue.take(requests);
      assert.equal(request.tag, "WatchUsers");
      yield* write({ _tag: "Chunk", clientId: 0, requestId: request.id, values: [[ada]] });

      yield* play.click(filtersButton);
      yield* play.click(button("Repository, 1 active"));
      yield* play.expect(button("store")).toHaveAttribute("aria-pressed", "true");
      yield* play.expect(button("shop")).toHaveCount(1);
    }),
  ),
);

test(
  "the audit log removes only the unchecked filter from a batch link",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* testDashboard;
      const route = AppRoute.AuditLog({ search: { ...search, batch: batch.id } });

      const context = yield* Layer.build(
        Layer.merge(
          Router.memory({ ...routing, url: AppRoute.print(route) }),
          Layer.mock(Hub, hub),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      );

      const play = yield* HtmlPlay.make(AuditLogFilters, { route, fleet, admin: false }).pipe(
        Effect.provide(context),
      );

      yield* play.click(filtersButton);
      yield* play.click(button("Outcome, 1 active"));
      yield* play.click(button("Failed"));
      assert.equal(
        Context.get(context, Router.Router).location().url,
        AppRoute.AuditLog.href({
          search: { machines: [machine.id], repositories: [repository.key], batch: batch.id },
        }),
      );
    }),
  ),
);

test("the audit log distinguishes an empty log, no matches and an unavailable log", () => {
  const scene = HtmlScene.start(AuditLogPage, { route: AppRoute.AuditLog(), admin: false });
  assert(scene.query(Locator.attr("data-loading", "settings")));
  scene.loaded("fleet", { status: "Reconnecting", snapshot: null });
  assert(scene.query(Locator.text("Can't reach the hub")));
  scene.loaded("page", { _tag: "Ready", value: { entries: [], hasMore: false } });
  assert(scene.query(Locator.text("Nothing recorded yet")));
  scene.loaded("page", { _tag: "Failed", retrying: true, message: "Try again." });
  assert(scene.query(Locator.text("Try again.")));

  const filtered = HtmlScene.start(AuditLogPage, { route: history, admin: false }).loaded("page", {
    _tag: "Ready",
    value: { entries: [], hasMore: false },
  });

  assert(filtered.query(button("Clear filters")));
});

test("the audit log names a client acting for its owner, and hides its name and the project's from an admin", () => {
  const entry = {
    _tag: "Event",
    at,
    event: { _tag: "ProjectRenamed" },
    by: {
      userId: UserId.make("aaaaaaaa-0000-4000-8000-000000000031"),
      name: "Ada",
      viaClient: true,
    },
  } as const;

  const detail = { name: "Garden", previousName: "Orchard", viaClient: "Notebook" };

  const scene = HtmlScene.start(AuditLogPage, { route: AppRoute.AuditLog(), admin: false }).loaded(
    "page",
    {
      _tag: "Ready",
      value: {
        entries: [
          { ...entry, detail },
          { ...entry, detail: null },
        ],
        hasMore: false,
      },
    },
  );

  assert(scene.query(Locator.text("Renamed the project Orchard to Garden")));
  assert(scene.query(Locator.text("by Notebook for Ada")));
  assert(scene.query(Locator.text("Renamed a project")));
  assert(scene.query(Locator.text("by a client for Ada")));
});

test("a moved session's entry names the projects that are known", () => {
  const moved = (detail: OwnerDetail) => describeEvent({ event: { _tag: "SessionMoved" }, detail });

  assert.deepEqual(
    [moved({ name: "Pond", previousName: "Orchard" }), moved({ name: "Pond" }), moved({})],
    [
      "Moved a session from Orchard to Pond",
      "Moved a session to Pond",
      "Moved a session to another project",
    ],
  );
});

test("the audit log tells a replaced token from a new connection", () => {
  const connected = {
    _tag: "GithubConnected",
    login: "gardener",
    owner: GithubOwner.make("orchard"),
  } as const;

  assert.deepEqual(
    [connected, { ...connected, replaced: true } as const].map((event) =>
      describeEvent({ event, detail: null }),
    ),
    [
      "Connected GitHub for orchard as gardener",
      "Replaced the GitHub token for orchard, connected as gardener",
    ],
  );
});

test("the audit log keeps what a T3 Code project looked like, and hides it from other admins", () => {
  const event = {
    _tag: "ProjectMirrored",
    machineId: MachineId.make("aaaaaaaa-0000-4000-8000-000000000051"),
    machineName: "Birch",
    confirmed: true,
  } as const;

  const mirrored = { added: false, restored: false, folders: [], archived: [] };

  assert.deepEqual(
    [
      describeEvent({
        event,
        detail: {
          name: "Orchard",
          previousName: "orchard-web",
          mirrored: {
            ...mirrored,
            previousIcon: "leaf (green)",
            folders: ["/code/orchard-api"],
            archived: ["orchard-api"],
          },
        },
      }),
      describeEvent({
        event: { ...event, confirmed: false },
        detail: {
          name: "Orchard",
          mirrored: { ...mirrored, added: true, folders: ["/code/orchard-web"] },
        },
      }),
      describeEvent({ event, detail: null }),
    ],
    [
      "Synced the project Orchard to T3 Code on Birch: renamed it from “orchard-web”, changed its icon from leaf (green), added /code/orchard-api and archived “orchard-api”",
      "May have synced the project Orchard to T3 Code on Birch: added it and added /code/orchard-web",
      "Synced a project to T3 Code on Birch",
    ],
  );
});

test("the audit log names the disk whose alert was turned off", () => {
  const event = {
    _tag: "AlertSwitched",
    condition: "disk-nearly-full",
    title: "Disk nearly full on barn",
    on: false,
  } as const;

  const described = (changes: { title?: null; place: string | null }) =>
    describeEvent({ event: { ...event, ...changes }, detail: null });

  assert.deepEqual(
    ["/archive", "/"].map((place) => described({ place })),
    [
      'Turned off the alert "Disk nearly full on barn" for /archive',
      'Turned off the alert "Disk nearly full on barn" for Root',
    ],
  );
  assert.equal(described({ title: null, place: null }), 'Turned off "Disk nearly full" alerts');
});

test("one entry names everything that was changed together", () => {
  const described = (event: HubEvent, detail: OwnerDetail | null) =>
    describeEvent({ event, detail });

  const client = { _tag: "ClientChanged" } as const;
  const person = { userId: UserId.make("aaaaaaaa-0000-4000-8000-000000000031"), name: "Ada" };
  assert.deepEqual(
    [
      described(client, {
        name: "Study",
        previousName: "Notebook",
        projectsChanged: true,
        sessionAccess: true,
      }),
      described(client, { name: "Study", projectsChanged: true, sessionAccess: false }),
      described(client, {
        name: "Study",
        containerControlAccess: false,
        containerCleanupAccess: true,
      }),
      described(client, { name: "Study" }),
      described(client, null),
      described(
        { _tag: "LibraryItemChanged" },
        { name: "Lid drawing", previousName: "Lid", projectsChanged: true },
      ),
      described({ _tag: "LibraryItemChanged" }, { name: "Lid drawing", folder: "Drawings" }),
      described({ _tag: "LibraryItemChanged" }, { name: "Lid drawing", folder: null }),
      described({ _tag: "LibraryItemChanged" }, { name: "Lid drawing", pinned: true }),
      described({ _tag: "LibraryItemChanged" }, { name: "Lid drawing", iconChanged: true }),
      described(
        { _tag: "LibraryItemChanged" },
        { name: "Lid drawing", projectsChanged: true, folder: null, pinned: false },
      ),
      described(
        {
          _tag: "AccountChanged",
          ...person,
          role: "admin",
          fields: ["Name", "Email", "Role"],
        },
        null,
      ),
      described(
        {
          _tag: "AccountChanged",
          ...person,
          role: "user",
          fields: ["Role"],
          roleFrom: "ProviderGroup",
        },
        null,
      ),
    ],
    [
      "Renamed the client Notebook to Study, changed the projects it can use and allowed it to read sessions",
      "Changed the projects Study can use and stopped it from reading sessions",
      "Stopped Study from controlling containers and allowed it to request Docker clean-up",
      "Named the client Study",
      "Changed a client",
      "Renamed “Lid” to “Lid drawing” in the Library and changed its project",
      "Moved “Lid drawing” to the folder “Drawings” in the Library",
      "Moved “Lid drawing” out of its folder in the Library",
      "Pinned “Lid drawing” in the Library",
      "Changed the icon of “Lid drawing” in the Library",
      "Changed the project of “Lid drawing”, moved it out of its folder and unpinned it",
      "Made Ada an admin and changed their name and email",
      "Made Ada a user because they’re not in the OpenID Connect admin group",
    ],
  );
});

test(
  "the audit log hides rows from previous filters while the next results load",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;
      const route = AppRoute.AuditLog();

      const context = yield* Layer.build(
        Layer.mergeAll(
          Router.memory({ ...routing, url: AppRoute.print(route) }),
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.never),
          LiveRuns.toLayer(() => Stream.never),
          TestHost.layer(),
        ),
      );

      const play = yield* HtmlPlay.make(AuditLogPage, { route, admin: false }).pipe(
        Effect.provide(context),
      );

      const request = yield* Queue.take(requests);
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: request.id,
        values: [
          {
            entries: [
              {
                _tag: "Event",
                at,
                event: { _tag: "MachineRenamed", machineId: machine.id, from: "old", to: "new" },
                by: null,
                detail: null,
              },
            ],
            hasMore: false,
          },
        ],
      });
      const renamed = Locator.text("new", { exact: true });
      yield* play.expect(renamed).toHaveCount(1);
      play.root.setProps({ route: history, admin: false });
      yield* TestHost.settle.pipe(Effect.provide(context));
      assert.match(yield* Queue.take(requests), {
        tag: "WatchActivity",
        payload: { filter: { outcomes: ["Failed"] } },
      });
      assert.equal(play.root.query(renamed), undefined);
      assert(play.root.query(Locator.attr("data-loading", "settings")));
    }),
  ),
);

test(
  "an audit log entry keeps the focus when a newer one arrives",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;
      const route = AppRoute.AuditLog();

      const play = yield* HtmlPlay.make(AuditLogPage, { route, admin: false }).pipe(
        Effect.provide(
          yield* Layer.build(
            Layer.mergeAll(
              Router.memory({ ...routing, url: AppRoute.print(route) }),
              Layer.mock(Hub, hub),
              LiveFleet.toLayer(() => Stream.never),
              LiveRuns.toLayer(() => Stream.never),
              TestHost.layer(),
            ),
          ),
        ),
      );

      const request = yield* Queue.take(requests);
      assert.equal(request.tag, "WatchActivity");

      const renamed = (recordedAt: number, to: string) => ({
        _tag: "Event" as const,
        at: DateTime.makeUnsafe(recordedAt),
        event: { _tag: "MachineRenamed" as const, machineId: machine.id, from: "old", to },
        by: null,
        detail: null,
      });

      const show = (entries: ReadonlyArray<ReturnType<typeof renamed>>) =>
        write({
          _tag: "Chunk",
          clientId: 0,
          requestId: request.id,
          values: [{ entries, hasMore: false }],
        });

      const shown = [renamed(2, "second"), renamed(1, "first")];
      const first = HtmlLocator.role("row", { name: /first/ });
      yield* show(shown);
      yield* play.expect(first).toExist();
      yield* play.focus(first);
      yield* show([renamed(3, "third"), ...shown]);
      yield* play.expect(HtmlLocator.role("row", { name: /third/ })).toExist();
      yield* play.expect(first).toBeFocused();
    }),
  ),
);

test(
  "the audit log keeps an oversized filter in the URL until it is cleared without sending it to the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests } = yield* testDashboard;

      const repositories = Array.from({ length: 501 }, (_, i) =>
        RepositoryKey.make("remote:example.com/" + String(i)),
      );

      const route = AppRoute.AuditLog({ search: { repositories } });
      const url = AppRoute.print(route);

      const context = yield* Layer.build(
        Layer.mergeAll(
          Router.memory({ ...routing, url }),
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.never),
          LiveRuns.toLayer(() => Stream.never),
          TestHost.layer(),
        ),
      );

      const play = yield* HtmlPlay.make(AuditLogPage, { route, admin: false }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(HtmlLocator.role("alert")).toHaveCount(1);
      assert.equal(yield* Queue.size(requests), 0);
      const router = Context.get(context, Router.Router);
      assert.equal(router.location().url, url);
      yield* play.click(button("Clear filters"));
      assert.equal(router.location().url, AppRoute.AuditLog.href());
    }),
  ),
);

test(
  "the audit log watches the requested filters and expands the window without dropping them",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(AuditLogPage, { route: history, admin: false }).pipe(
        Effect.provide(
          yield* Layer.build(
            Layer.mergeAll(
              Router.memory({ ...routing, url: AppRoute.print(history) }),
              Layer.mock(Hub, hub),
              LiveFleet.toLayer(() => Stream.never),
              LiveRuns.toLayer(() => Stream.never),
              TestHost.layer(),
            ),
          ),
        ),
      );

      const request = yield* Queue.take(requests);

      const filter = {
        machineIds: [machine.id],
        repositoryKeys: [repository.key],
        outcomes: search.outcomes,
      };

      assert.match(request, { tag: "WatchActivity", payload: { limit: activityPageSize, filter } });
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: request.id,
        values: [
          {
            entries: [{ _tag: "Batch", batch }],
            hasMore: true,
          },
        ],
      });
      yield* play.expect(button("Show older")).toHaveCount(1);
      assert.equal(
        play.root.get(HtmlLocator.role("link", { name: /Fetch shop/ })).attrs?.href,
        AppRoute.AuditLog.href({ search: { ...search, batch: batch.id } }),
      );
      yield* play.click(button("Show older"));
      assert.match(yield* Queue.take(requests), {
        tag: "WatchActivity",
        payload: { limit: activityPageSize * 2, filter },
      });
      yield* play.expect(HtmlLocator.role("link", { name: /Fetch shop/ })).toExist();
      assert.equal(play.root.get(button("Show older")).attrs?.["aria-disabled"], "true");
    }),
  ),
);

test("the audit log links past the most entries it can show at once, and back to the newest", () => {
  const scene = HtmlScene.start(AuditLogPage, { route: history, admin: false }).keepPending(
    "fleet",
  );

  const page = {
    _tag: "Ready",
    value: { entries: [{ _tag: "Batch", batch }], hasMore: true },
  } as const;

  scene.loaded("page", page);

  for (let shown = activityPageSize; shown < activityLimit; shown += activityPageSize) {
    scene.click(button("Show older")).loaded("page", page).keepPending(FocusOlderEntry);
  }

  assert(!scene.query(button("Show older")));

  const older = AppRoute.AuditLog({ search: { ...search, before: at } });
  const link = (name: string) => HtmlLocator.role("link", { name });
  assert.equal(scene.get(link("Show older entries")).attrs?.href, AppRoute.print(older));

  const past = HtmlScene.start(AuditLogPage, { route: older, admin: false });
  assert.equal(
    past.get(link("Show the newest entries")).attrs?.href,
    AppRoute.AuditLog.href({ search }),
  );
});

test(
  "Running cancels one run, keeps filters in links and shows when all work has finished",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, current } = yield* testDashboard;
      const route = AppRoute.Running({ search });

      const runs = yield* SubscriptionRef.make({
        activeBatches: [batch],
        active: [run],
        latest: [],
      });

      const play = yield* HtmlPlay.make(RunningPage, { route }).pipe(
        Effect.provide(
          yield* Layer.build(
            Layer.mergeAll(
              Router.memory(routing),
              Layer.mock(Hub, hub),
              TestHost.layer(),
              LiveFleet.toLayer(() => Stream.never),
              LiveRuns.toLayer(() => SubscriptionRef.changes(runs)),
            ),
          ),
        ),
      );

      const cancel = button("Cancel shop on studio");
      yield* play.expect(cancel).toHaveCount(1);
      assert.equal(
        play.root.get(HtmlLocator.role("progressbar")).attrs?.["aria-valuetext"],
        "1 of 2 finished",
      );
      assert.equal(
        play.root.get(HtmlLocator.role("link", { name: /Fetch shop/ })).attrs?.href,
        AppRoute.Running.href({ search: { ...search, batch: batch.id } }),
      );
      yield* play.click(cancel);
      assert.match(yield* Queue.take(requests), {
        tag: "Cancel",
        payload: { target: { _tag: "Run", runId: run.id } },
      });
      yield* play.expect(button("Cancelling… shop on studio")).toHaveCount(1);
      yield* SubscriptionRef.set(current, null);
      yield* play.click(button("Cancel the rest"));
      yield* play.expect(Locator.text("hub")).toHaveCount(1);
      yield* SubscriptionRef.set(runs, { activeBatches: [], active: [], latest: [] });
      const link = HtmlLocator.role("link", { name: "Show history" });
      yield* play.expect(link).toHaveCount(1);
      assert.equal(play.root.get(link).attrs?.href, AppRoute.AuditLog.href({ search }));
    }),
  ),
);

test(
  "Running says it can't reach the hub instead of that nothing is running",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* testDashboard;

      const runs = yield* SubscriptionRef.make<RunsSnapshot | null>(null);

      const play = yield* HtmlPlay.make(RunningPage, { route: AppRoute.Running() }).pipe(
        Effect.provide(
          yield* Layer.build(
            Layer.mergeAll(
              Router.memory(routing),
              Layer.mock(Hub, hub),
              TestHost.layer(),
              LiveFleet.toLayer(() =>
                Stream.make({ status: "Reconnecting" as const, snapshot: null }),
              ),
              LiveRuns.toLayer(() =>
                SubscriptionRef.changes(runs).pipe(Stream.filter(Predicate.isNotNull)),
              ),
            ),
          ),
        ),
      );

      yield* play.expect(Locator.text("Can't reach the hub")).toHaveCount(1);
      assert.equal(play.root.query(Locator.text("Nothing is running")), undefined);
      yield* SubscriptionRef.set(runs, { activeBatches: [], active: [], latest: [] });
      yield* play.expect(Locator.text("Nothing is running")).toHaveCount(1);
      yield* play.expect(Locator.text("Can't reach the hub")).toBeAbsent();
    }),
  ),
);

const openRunningBatch = Effect.fnUntraced(function* (
  action: ActionBatch,
  active: readonly ActionRun[],
) {
  const { hub, requests, write } = yield* testDashboard;
  const route = AppRoute.Running({ search: { batch: action.id } });

  const context = yield* Layer.build(
    Layer.mergeAll(
      Router.memory({ ...routing, url: AppRoute.print(route) }),
      Layer.mock(Hub, hub),
      LiveFleet.toLayer(() => Stream.never),
      LiveRuns.toLayer(() => Stream.make({ activeBatches: [action], active, latest: [] })),
    ).pipe(Layer.provideMerge(TestHost.layer())),
  );

  const play = yield* HtmlPlay.make(RunningPage, { route }).pipe(Effect.provide(context));
  const request = yield* Queue.take(requests);
  yield* write({
    _tag: "Chunk",
    clientId: 0,
    requestId: request.id,
    values: [{ batch: action, runs: active.map((item) => ({ run: item, output: [] })) }],
  });
  yield* play
    .expect(Locator.inside(HtmlLocator.role("dialog"), HtmlLocator.role("listitem")))
    .toHaveCount(active.length);

  return { play, requests };
});

test(
  "Running and batch details distinguish pulls on two worktrees of the same repository",
  testEffect(() =>
    Effect.gen(function* () {
      const pull = {
        ...batch,
        kind: "Pull",
        counts: { ...batch.counts, Succeeded: 0, Queued: 1 },
      } as const;

      const queued: ActionRun = {
        ...run,
        id: RunId.make("aaaaaaaa-0000-4000-8000-000000000002"),
        path: featureCheckout.path,
        request: { _tag: "Pull", repositoryKey: repository.key, path: featureCheckout.path },
        state: { _tag: "Queued" },
      };

      const { play, requests } = yield* openRunningBatch(pull, [
        { ...run, request: { _tag: "Pull", repositoryKey: repository.key, path: checkout.path } },
        queued,
      ]);

      const cancel = button(`Cancel shop on studio at ${queued.path}`);
      assert.equal(play.root.all(Locator.text(queued.path, { exact: true })).length, 2);
      yield* play.expect(cancel).toHaveCount(2);
      yield* play.click(Locator.inside(HtmlLocator.role("dialog"), cancel));
      assert.match(yield* Queue.take(requests), {
        tag: "Cancel",
        payload: { target: { _tag: "Run", runId: queued.id } },
      });
    }),
  ),
);

for (const state of ["Queued", "Running"] as const) {
  test(
    `Running and batch details offer cancellation only before a purge starts (${state})`,
    testEffect(() =>
      Effect.gen(function* () {
        const purge: ActionRun = {
          ...run,
          request: {
            _tag: "Purge",
            target: { _tag: "Checkout", id: TrashId.make("aaaaaaaa-0000-4000-8000-000000000021") },
          },
          state: state === "Queued" ? { _tag: "Queued" } : run.state,
        };

        const counts = { ...batch.counts, Running: 0, Succeeded: 0, [state]: 1 };
        const { play } = yield* openRunningBatch({ ...batch, kind: "Purge", counts }, [purge]);
        const buttons = state === "Queued" ? 2 : 0;
        assert.equal(play.root.all(button("Cancel shop on studio")).length, buttons);
        assert.equal(play.root.all(button("Cancel the rest")).length, buttons);
        assert.equal(
          play.root.all(Locator.text("Must finish")).length,
          state === "Running" ? 2 : 0,
        );
      }),
    ),
  );
}

test("a second cancellation waits for the hub to answer the first", () => {
  const story = Story.start(CancelButton, { target: { _tag: "Run", runId: run.id } });
  story.send({ _tag: "RequestedCancellation" });
  const pending = story.pending[0];
  assert(pending);
  story.keepPending(pending.command).send({ _tag: "RequestedCancellation" });
  assert.equal(story.pending.length, 1);
  story
    .keepPending(pending.command)
    .send({ _tag: "FailedToConfirm", message: "Check whether the action stopped." });
  assert.equal(story.model.pending, false);
  assert.equal(story.model.error, "Check whether the action stopped.");
});

test(
  "a running batch opens its output, cancels the rest and keeps filters on Escape",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;
      const route = AppRoute.Running({ search: { ...search, batch: batch.id } });

      const context = yield* Layer.build(
        Layer.mergeAll(
          Router.memory({ ...routing, url: AppRoute.print(route) }),
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.never),
          LiveRuns.toLayer(() => Stream.never),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      );

      const play = yield* HtmlPlay.make(RunningPage, { route }).pipe(Effect.provide(context));
      const request = yield* Queue.take(requests);
      assert.match(request, { tag: "WatchBatch", payload: { batchId: batch.id } });
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: request.id,
        values: [{ batch, runs: [{ run, output: ["line 1", "line 2"] }] }],
      });
      const tab = (name: string) => play.root.get(HtmlLocator.role("link", { name })).attrs?.href;
      assert.equal(tab("History"), AppRoute.AuditLog.href({ search }));
      assert.equal(tab("Running"), AppRoute.Running.href({ search }));
      yield* play.expect(Locator.text("Git output")).toHaveCount(1);
      assert(play.root.query(Locator.text("line 1\nline 2")));
      yield* play.click(button("Cancel the rest"));
      const cancel = yield* Queue.take(requests);
      assert.match(cancel, {
        tag: "Cancel",
        payload: { target: { _tag: "Batch", batchId: batch.id } },
      });
      yield* write({ _tag: "Exit", clientId: 0, requestId: cancel.id, exit: Exit.void });
      yield* play.expect(button("Cancel the rest")).toHaveCount(1);
      yield* pressEscape.pipe(Effect.provide(context));
      assert.equal(
        Context.get(context, Router.Router).location().url,
        AppRoute.Running.href({ search }),
      );
    }),
  ),
);

test(
  "a storage error leaves a dismissible panel",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;
      const route = AppRoute.Running({ search: { batch: batch.id } });

      const play = yield* HtmlPlay.make(RunningPage, { route }).pipe(
        Effect.provide(
          yield* Layer.build(
            Layer.mergeAll(
              Router.memory(routing),
              Layer.mock(Hub, hub),
              TestHost.layer(),
              LiveFleet.toLayer(() => Stream.never),
              LiveRuns.toLayer(() => Stream.never),
            ),
          ),
        ),
      );

      const request = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The hub couldn't access its data. Try again.");
      assert(play.root.query(button("Close")));
    }),
  ),
);

test(
  "selecting another filter on the audit log keeps the existing filters in the URL",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;
      const route = AppRoute.AuditLog({ search: { outcomes: ["Skipped"] } });

      const context = yield* Layer.build(
        Layer.merge(
          Router.memory({ ...routing, url: AppRoute.print(route) }),
          Layer.mock(Hub, hub),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      );

      const play = yield* HtmlPlay.make(AuditLogFilters, { route, fleet, admin: true }).pipe(
        Effect.provide(context),
      );

      const request = yield* Queue.take(requests);
      assert.equal(request.tag, "WatchUsers");
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: request.id,
        values: [[ada]],
      });

      yield* play.click(filtersButton);
      yield* play.click(button("Kind"));
      yield* play.expect(button("Accounts and sign-in")).toHaveCount(1);
      yield* play.click(button("Projects"));
      yield* play.click(button("Kind, back to all filters"));
      yield* play.click(button("Person"));
      yield* play.click(button("Ada"));
      yield* play.click(button("Person, back to all filters"));
      yield* play.click(button(/^Machine/u));
      yield* play.click(button("studio"));
      yield* play.click(button("Machine, back to all filters"));
      yield* play.click(button(/^Repository/u));
      yield* play.click(button(repository.name));
      const url = Context.get(context, Router.Router).location().url;
      assert.equal(
        url,
        AppRoute.AuditLog.href({
          search: { ...search, outcomes: ["Skipped"], kinds: ["Projects"], people: [ada.id] },
        }),
      );
    }),
  ),
);

test("the audit log distinguishes expired Library versions from manual deletions", () => {
  const entry = {
    event: { _tag: "LibraryExpired" },
    by: null,
    detail: { name: "Report", version: 2 },
  } as const;

  assert.equal(describeActor(entry), "FleetFrog");
  assert.equal(
    describeEvent(entry),
    "Permanently deleted version 2 of “Report” after 30 days in the Library trash",
  );

  const manual = { ...entry, event: { _tag: "LibraryErased" } } as const;

  assert.equal(describeActor(manual), null);
  assert.equal(
    describeEvent(manual),
    "Permanently deleted version 2 of “Report” from the Library trash",
  );
});
