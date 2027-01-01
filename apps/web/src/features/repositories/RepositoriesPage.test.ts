import { Effect, Exit, Queue, Layer, Stream, SubscriptionRef } from "effect";
import { Router } from "effect/ui";
import { HtmlPlay, HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { TestHost, Locator, Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { Hub, LiveFleet, LiveRuns } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { admin } from "#/rpc/testDashboard.ts";
import { ClosePanel } from "#/ui/closePanel.ts";
import { keepTabInView } from "#/ui/PageTabs.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import { watchShown } from "#/ui/watchShown.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import {
  RepositoryGroupId,
  defaultRepositoryLayout,
  unsavedRepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, machine, repository } from "../actions/testActionTargets.ts";
import { CurrentPreferences, PreferencesService } from "../preferences/PreferencesService.ts";
import { RepositoryPanel } from "./panel/RepositoryPanel.ts";
import {
  EscapeSelection,
  RepositoriesPage,
  FocusFullScreenPanel,
  RestoreFocus,
  ScrollToCell,
} from "./RepositoriesPage.ts";
import { RepositoryGrid } from "./RepositoryGrid.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";
import { RepositoryToolbar } from "./RepositoryToolbar.ts";
import { testLayoutDashboard } from "./testLayoutDashboard.ts";

const summaryFit = Locator.attr("data-grid-fit", "summary");
const rowFit = Locator.attr("data-grid-fit", "rows");

const route = AppRoute.RepositoryGrid({
  search: {
    q: "shop",
    repo: repository.key,
    machine: machine.id,
    path: "/work/shop",
    tab: "about",
    filter: "changes",
  },
});

const live = {
  status: "Live" as const,
  snapshot: { fleet, receivedAt: machine.pairedAt },
};

const narrowMark = watchShown({ mark: "narrow" });

const session = { preferences: defaultPreferences, repositoryLayout: unsavedRepositoryLayout };

test("previewing a hidden machine only saves the column choice on Apply", () => {
  const columns = { columnOrder: [], hiddenColumns: [machine.id] };

  const page = Story.start(RepositoriesPage, { route })
    .loaded("preferences", defaultPreferences)
    .loaded("hub", live)
    .loaded("layout", defaultRepositoryLayout)
    .loaded("session", { ...session, _tag: "Open" });

  const previewed = page.send({
    _tag: "Previewed",
    preview: { sessions: false, sort: "name", groupByOwner: false, columns },
  });

  assert.deepEqual(previewed.pending, []);
  const applied = previewed.send({ _tag: "Applied", sessions: false, columns });

  assert.deepEqual(applied.pending[0]?.command.args, {
    patch: { gridColumns: { hiddenColumns: [machine.id] } },
  });
});

test("clearing search or filters replaces just that search parameter, closing drops all detail parameters", () => {
  const start = () =>
    Story.start(RepositoriesPage, { route })
      .loaded("preferences", defaultPreferences)
      .loaded("hub", live)
      .loaded("layout", defaultRepositoryLayout)
      .loaded("session", { ...session, _tag: "Open" });

  const cleared = start().send({ _tag: "Filtered", filter: "all" });
  assert.deepEqual(cleared.pending[0]?.command.args, {
    route,
    patch: { filter: undefined },
    history: "replace",
    scroll: false,
  });
  const searched = start().send({ _tag: "Searched", query: "" });
  assert.deepEqual(searched.pending[0]?.command.args, {
    route,
    patch: { q: undefined },
    history: "replace",
    scroll: false,
  });
  const hidden = start().send({ _tag: "ResetFilters", hidden: true });
  assert.match(hidden.pending[0]?.command.args, { patch: { q: undefined, filter: "hidden" } });
  const showedAll = start().send({ _tag: "ResetFilters", hidden: false });
  assert.deepEqual(showedAll.pending[0]?.command.args, {
    route,
    patch: { q: undefined, filter: undefined },
    history: "replace",
    scroll: false,
  });
  const closed = start().send({ _tag: "Closed" });
  assert.deepEqual(closed.pending[0]?.command.args, {
    closed: AppRoute.RepositoryGrid({ search: { q: "shop", filter: "changes" } }),
  });
});

test("toggling Summary saves the opposite of the layout that fits", () => {
  const grid = () =>
    HtmlScene.start(RepositoriesPage, {
      route: AppRoute.RepositoryGrid({ search: {} }),
    })
      .loaded("preferences", defaultPreferences)
      .loaded("hub", live)
      .loaded("layout", defaultRepositoryLayout)
      .loaded("session", { ...session, _tag: "Open" })
      .expectMount(keepTabInView({ current: "Grid" }))
      .mounted(narrowMark, false);

  const wide = grid()
    .mounted(rowFit, watchOverflow, false)
    .mounted(summaryFit, watchOverflow, false);

  wide.childEmit(RepositoryToolbar, "toolbar", { _tag: "ToggledSummary" });
  assert.deepEqual(wide.pending[0]?.command.args, { open: false });

  const crowded = grid()
    .mounted(rowFit, watchOverflow, false)
    .mounted(summaryFit, watchOverflow, true);

  crowded.childEmit(RepositoryToolbar, "toolbar", { _tag: "ToggledSummary" });
  assert.deepEqual(crowded.pending[0]?.command.args, { open: true });
});

test("on a narrow screen the summary opens over the grid, and a repository opened from it closes back to it", () => {
  const grid = AppRoute.RepositoryGrid({ search: { q: "shop" } });
  const summary = AppRoute.RepositoryGrid({ search: { q: "shop", summary: true } });

  const scene = HtmlScene.start(RepositoriesPage, { route: grid })
    .loaded("preferences", defaultPreferences)
    .loaded("hub", live)
    .loaded("layout", defaultRepositoryLayout)
    .loaded("session", { ...session, _tag: "Open" })
    .expectMount(keepTabInView({ current: "Grid" }))
    .mounted(rowFit, watchOverflow, false)
    .mounted(summaryFit, watchOverflow, false)
    .mounted(narrowMark, true);

  const covered = () => scene.query(Locator.attr("data-repository-open", "fullscreen"));

  scene.childEmit(RepositoryToolbar, "toolbar", { _tag: "ToggledSummary" });
  assert.match(scene.pending[0]?.command.args, { patch: { summary: true }, history: "push" });
  scene.keepPending(Router.PatchSearch);
  assert(!covered());

  scene.props({ route: summary }).expectMount(EscapeSelection({}));
  assert(covered());

  scene.props({
    route: AppRoute.RepositoryGrid({ search: { ...summary.search, repo: repository.key } }),
  });
  scene.childEmit(RepositoryPanel, "panel", { _tag: "Closed" });
  assert.deepEqual(scene.pending.at(-1)?.command.args, { closed: summary });
  scene.keepPending(ClosePanel);

  scene.props({ route: summary });
  assert.deepEqual(scene.pending.at(-1)?.command.args, {
    selection: { repository: repository.key, machine: null },
    inSummary: true,
    section: null,
  });
  scene.keepPending(RestoreFocus);
  scene.childEmit(RepositoryPanel, "panel", { _tag: "Closed" });
  assert.deepEqual(scene.pending.at(-1)?.command.args, { closed: grid });
});

test("returning from a full-screen checkout restores the previous cell on history navigation", () => {
  const grid = AppRoute.RepositoryGrid({ search: { q: "shop" } });

  const scene = HtmlScene.start(RepositoriesPage, { route: grid })
    .loaded("preferences", defaultPreferences)
    .loaded("hub", live)
    .loaded("layout", defaultRepositoryLayout)
    .loaded("session", { ...session, _tag: "Open" })
    .expectMount(keepTabInView({ current: "Grid" }))
    .mounted(rowFit, watchOverflow, false)
    .mounted(summaryFit, watchOverflow, false)
    .mounted(narrowMark, true)
    .props({ route: AppRoute.RepositoryGrid({ search: { repo: repository.key } }) })
    .props({ route })
    .expectMount(EscapeSelection({}));

  assert.equal(scene.pending.length, 0);
  scene.props({ route: grid }).expectMount(keepTabInView({ current: "Grid" }));
  assert.deepEqual(scene.pending[0]?.command.args, {
    selection: { repository: repository.key, machine: machine.id },
    inSummary: false,
    section: null,
  });
});

test("closing a repository returns to the summary section it was opened from, or to the grid", () => {
  const grid = AppRoute.RepositoryGrid({ search: {} });
  const selection = { repository: repository.key, machine: machine.id };

  const opened = AppRoute.RepositoryGrid({
    search: { repo: selection.repository, machine: selection.machine },
  });

  const scene = HtmlScene.start(RepositoriesPage, { route: grid })
    .loaded("preferences", defaultPreferences)
    .loaded("hub", live)
    .loaded("layout", defaultRepositoryLayout)
    .loaded("session", { ...session, _tag: "Open" })
    .expectMount(keepTabInView({ current: "Grid" }))
    .mounted(rowFit, watchOverflow, false)
    .mounted(summaryFit, watchOverflow, false)
    .mounted(narrowMark, false)
    .childEmit(RepositoryPanel, "panel", {
      _tag: "Selected",
      ...selection,
      summarySection: "toPush",
    });

  scene.keepPending(Router.PatchSearch).keepPending(ScrollToCell);
  scene
    .props({ route: opened })
    .expectMount(EscapeSelection({}))
    .props({ route: grid })
    .expectMount(keepTabInView({ current: "Grid" }));
  assert.deepEqual(scene.pending.at(-1)?.command.args, {
    selection,
    inSummary: true,
    section: "toPush",
  });
  scene.keepPending(RestoreFocus);

  scene.props({ route: opened }).expectMount(EscapeSelection({}));
  scene.mounted(narrowMark, true);
  scene
    .keepPending(FocusFullScreenPanel)
    .props({ route: grid })
    .expectMount(keepTabInView({ current: "Grid" }));
  assert.match(scene.pending.at(-1)?.command.args, { inSummary: false });
  scene.keepPending(RestoreFocus).mounted(narrowMark, false);

  scene.childEmit(RepositoryGrid, "grid", { _tag: "Selected", selection });
  scene.keepPending(Router.PatchSearch).keepPending(ScrollToCell);
  scene
    .props({ route: opened })
    .expectMount(EscapeSelection({}))
    .props({ route: grid })
    .expectMount(keepTabInView({ current: "Grid" }));
  assert.deepEqual(scene.pending.at(-1)?.command.args, {
    selection,
    inSummary: false,
    section: null,
  });
});

test("the toolbar and grid navigate independently, resetting the checkout path on selection", () => {
  const emptyRoute = AppRoute.RepositoryGrid({ search: {} });

  const start = () =>
    HtmlScene.start(RepositoriesPage, { route: emptyRoute })
      .loaded("preferences", defaultPreferences)
      .loaded("hub", live)
      .loaded("layout", defaultRepositoryLayout)
      .loaded("session", { ...session, _tag: "Open" })
      .expectMount(keepTabInView({ current: "Grid" }))
      .mounted(rowFit, watchOverflow, false)
      .mounted(summaryFit, watchOverflow, false)
      .mounted(narrowMark, false);

  const searched = start().childEmit(RepositoryToolbar, "toolbar", {
    _tag: "Searched",
    query: "api",
  });

  assert.match(searched.pending[0]?.command.args, { history: "replace", patch: { q: "api" } });

  const filtered = start().childEmit(RepositoryToolbar, "toolbar", {
    _tag: "Filtered",
    filter: "out-of-sync",
  });

  assert.match(filtered.pending[0]?.command.args, {
    history: "replace",
    patch: { filter: "out-of-sync" },
  });

  const selected = start().childEmit(RepositoryGrid, "grid", {
    _tag: "Selected",
    selection: { repository: repository.key, machine: null },
  });

  assert.deepEqual(selected.pending[0]?.command.args, {
    route: emptyRoute,
    history: "push",
    scroll: false,
    patch: { repo: repository.key, machine: undefined, path: undefined },
  });
  assert.deepEqual(selected.pending[1]?.command.args, {
    selection: { repository: repository.key, machine: null },
  });
  assert(selected.query(Locator.attr("data-fills-viewport")));
});

test("empty states distinguish connection loss, an updated hub, missing machines, and restricted access", () => {
  const scene = HtmlScene.start(RepositoriesPage, { route });
  assert(scene.query(Locator.attr("data-loading", "page")));
  scene.loaded("hub", { status: "Reconnecting", snapshot: null });
  assert(scene.query(Locator.text("Can't reach the hub")));
  scene.loaded("hub", { status: "Outdated", snapshot: null });
  assert(scene.query(Locator.text("Reload to open this page.")));
  scene
    .loaded("hub", {
      ...live,
      snapshot: { ...live.snapshot, fleet: { ...fleet, machines: [], repositories: [] } },
    })
    .loaded("session", { _tag: "Open", ...session })
    .expectMount(keepTabInView({ current: "Grid" }));
  const pair = HtmlLocator.role("link", { name: "Add machine" });
  assert.equal(scene.get(pair).attrs?.href, "/fleet/pair");
  scene.loaded("session", {
    ...session,
    _tag: "SignedIn",
    methods: { passwords: true, provider: null, tailscale: null },
    user: { ...admin, role: "user" },
  });
  assert.equal(scene.query(pair), undefined);
  assert(scene.query(Locator.text("Ask an admin to add a machine to Fleet.")));
  scene.loaded("hub", {
    ...live,
    snapshot: { ...live.snapshot, fleet: { ...fleet, repositories: [] } },
  });
  assert(scene.query(Locator.attr("data-loading", "page")));
  scene.loaded("hub", {
    ...live,
    snapshot: {
      ...live.snapshot,
      fleet: {
        ...fleet,
        repositories: [],
        machines: fleet.machines.map((each) => ({
          ...each,
          features: { repositories: false, sessions: true },
        })),
      },
    },
  });
  assert(scene.query(Locator.text("No machine has repositories turned on")));
  scene.loaded("hub", {
    ...live,
    snapshot: {
      ...live.snapshot,
      fleet: {
        ...fleet,
        repositories: [],
        machines: fleet.machines.map((each) => ({
          ...each,
          info: { ...each.info, supports: [] },
          features: { repositories: false, sessions: false },
        })),
      },
    },
  });
  assert(scene.query(Locator.text("The agents on your machines don't report repositories.")));
});

test(
  "removing the last repository retains empty groups and the group save result",
  testEffect(() =>
    Effect.gen(function* () {
      const emptyRoute = AppRoute.RepositoryGrid({ search: {} });
      const updates = yield* SubscriptionRef.make(live);

      const group = {
        id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000001"),
        name: "Tools",
        repositories: [],
      };

      const { service, requests, write } = yield* testLayoutDashboard({
        ...defaultRepositoryLayout,
        groups: [group],
      });

      const services = yield* Layer.build(
        Layer.mergeAll(
          Router.memory({ ...routing, url: "/" }),
          CurrentSession.toLayer(() => Stream.never),
          LiveFleet.toLayer(() => SubscriptionRef.changes(updates)),
          LiveRuns.toLayer(() => Stream.never),
          Layer.mock(Hub, {}),
          CurrentPreferences.toLayer(() => Stream.make(defaultPreferences)),
          Layer.mock(PreferencesService, {}),
          CurrentLayout.layer.pipe(
            Layer.provideMerge(Layer.succeed(RepositoryLayoutService, service)),
          ),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      );

      const play = yield* HtmlPlay.make(RepositoriesPage, { route: emptyRoute }).pipe(
        Effect.provide(services),
      );

      const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
      yield* play.click(button("Actions for shop"));
      yield* play.click(button("New group…"));
      const name = HtmlLocator.role("textbox", { name: "Name" });
      yield* play.type(name, "Draft");
      yield* play.click(button("Create group"));
      const request = yield* Queue.take(requests);
      yield* SubscriptionRef.set(updates, {
        ...live,
        snapshot: { ...live.snapshot, fleet: { ...fleet, repositories: [] } },
      });
      yield* Effect.yieldNow;
      yield* play.expect(Locator.text("Waiting for the first scan")).toExist();
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play.expect(Locator.text("may have applied")).toExist();
      assert.equal(HtmlLocator.value(play.root.get(name)), "Draft");
      yield* play.click(button("Cancel"));
      yield* play.click(button("Actions for Tools"));
      yield* play.expect(button("Edit group…")).toExist();
    }),
  ),
);

test("panel selection pushes a new target while tabs and working trees replace the current entry", () => {
  const open = () =>
    HtmlScene.start(RepositoriesPage, { route })
      .loaded("preferences", defaultPreferences)
      .loaded("hub", live)
      .loaded("layout", defaultRepositoryLayout)
      .loaded("session", { _tag: "Open", ...session })
      .mounted(rowFit, watchOverflow, false)
      .mounted(summaryFit, watchOverflow, false)
      .mounted(narrowMark, false)
      .expectMount(EscapeSelection({}));

  const selected = open().childEmit(RepositoryPanel, "panel", {
    _tag: "Selected",
    repository: repository.key,
    machine: null,
  });

  assert.deepEqual(selected.pending[0]?.command.args, {
    route,
    history: "replace",
    patch: { repo: repository.key, machine: undefined, path: undefined },
    scroll: false,
  });
  assert.deepEqual(selected.pending[1]?.command.args, {
    selection: { repository: repository.key, machine: null },
  });
  const path = open().childEmit(RepositoryPanel, "panel", { _tag: "ChosePath", path: "/src/shop" });
  assert.deepEqual(path.pending[0]?.command.args, {
    route,
    history: "replace",
    patch: { path: "/src/shop", tab: undefined },
    scroll: false,
  });

  const trees = open().childEmit(RepositoryPanel, "panel", {
    _tag: "ChoseTab",
    tab: "working-trees",
  });

  assert.deepEqual(trees.pending[0]?.command.args, {
    route,
    history: "replace",
    patch: { tab: undefined },
    scroll: false,
  });
  const about = open().childEmit(RepositoryPanel, "panel", { _tag: "ChoseTab", tab: "about" });
  assert.deepEqual(about.pending[0]?.command.args, {
    route,
    history: "replace",
    patch: { tab: "about" },
    scroll: false,
  });
});

const trashed = {
  id: TrashId.make("aaaaaaaa-0000-4000-8000-000000000011"),
  originalPath: "/work/tide-clock",
  identity: repository.identity,
  directoryName: "tide-clock",
  branch: "main",
  lastCommit: null,
  trashedAt: machine.pairedAt,
  firstSeenAt: machine.pairedAt,
  sizeBytes: 4096,
  worktrees: [],
};

test(
  "Grid links to the Archive and Trash for admins, and only while each holds something",
  testEffect(() =>
    Effect.gen(function* () {
      const withArchive = {
        ...live,
        snapshot: { ...live.snapshot, fleet: { ...fleet, archive: [repository] } },
      };

      const withTrash = {
        ...live,
        snapshot: {
          ...live.snapshot,
          fleet: { ...fleet, machines: [{ ...machine, trash: [trashed] }] },
        },
      };

      const signedIn = (role: "admin" | "user") => ({
        ...session,
        _tag: "SignedIn" as const,
        methods: { passwords: true, provider: null, tailscale: null },
        user: { ...admin, role },
      });

      const { service } = yield* testLayoutDashboard(defaultRepositoryLayout);

      for (const { hub, viewer, shown } of [
        { hub: withArchive, viewer: signedIn("admin"), shown: ["Archive1"] },
        { hub: withTrash, viewer: signedIn("admin"), shown: ["Trash1"] },
        { hub: withTrash, viewer: signedIn("user"), shown: [] },
        {
          hub: {
            ...live,
            snapshot: { ...live.snapshot, fleet: { ...fleet, sharedArchiveCount: 2 } },
          },
          viewer: signedIn("admin"),
          shown: ["Archive2"],
        },
        { hub: withArchive, viewer: signedIn("user"), shown: [] },
        { hub: live, viewer: signedIn("admin"), shown: [] },
      ]) {
        const services = yield* Layer.build(
          Layer.mergeAll(
            Router.memory({ ...routing, url: "/" }),
            CurrentSession.toLayer(() => Stream.make(viewer)),
            LiveFleet.toLayer(() => Stream.make(hub)),
            LiveRuns.toLayer(() => Stream.never),
            Layer.mock(Hub, {}),
            CurrentPreferences.toLayer(() => Stream.make(defaultPreferences)),
            Layer.mock(PreferencesService, {}),
            CurrentLayout.layer.pipe(
              Layer.provideMerge(Layer.succeed(RepositoryLayoutService, service)),
            ),
          ).pipe(Layer.provideMerge(TestHost.layer())),
        );

        const play = yield* HtmlPlay.make(RepositoriesPage, {
          route: AppRoute.RepositoryGrid({ search: {} }),
        }).pipe(Effect.provide(services));

        yield* play.expect(HtmlLocator.role("heading", { name: "Repos" })).toExist();
        const links = play.root.all(HtmlLocator.role("link", { name: /^(Archive|Trash)/ }));
        assert.deepEqual(links.map(Locator.textOf), shown);
      }
    }),
  ),
);
