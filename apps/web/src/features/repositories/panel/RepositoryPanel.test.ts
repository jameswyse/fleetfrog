import { Effect, Layer, Schema, Stream } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestUnconfirmed, LiveRuns } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { admin as account } from "#/rpc/testDashboard.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkoutWith,
  machine,
  mainGit,
  featureCheckout,
  repository,
  fleet,
} from "../../actions/testActionTargets.ts";
import { CurrentLayout, RepositoryLayoutService } from "../RepositoryLayoutService.ts";
import { RepositorySelection } from "../RepositorySelection.ts";
import { PanelEvents } from "./CellPanel.ts";
import { focusPanel } from "./PanelHeader.ts";
import { RepositoryPanel } from "./RepositoryPanel.ts";

const admin = {
  _tag: "Open",
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
} as const;

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const selection = { repository: repository.key, machine: machine.id };

const props = {
  selection,
  fleet,
  receivedAt: machine.pairedAt,
  path: null,
  tab: "working-trees",
  summary: false,
} as const;

const layer = Layer.mergeAll(
  LiveRuns.toLayer(() => Stream.make({ active: [], activeBatches: [], latest: [] })),
  CurrentSession.toLayer(() => Stream.make(admin)),
  CurrentLayout.toLayer(() => Stream.make(unsavedRepositoryLayout.layout)),
  Layer.mock(RepositoryLayoutService, {}),
  Layer.mock(Hub, { startBatch: () => Effect.fail(new HubRequestUnconfirmed({})) }),
).pipe(Layer.provideMerge(TestHost.layer()));

test("the fleet overview selects a changed checkout and the repository lists the same machine", () => {
  const changed = {
    ...repository,
    checkouts: [
      {
        machineId: machine.id,
        checkout: checkoutWith({ ...mainGit, untracked: { items: ["todo"], total: 1 } }),
      },
    ],
  };

  const snapshot = { ...fleet, repositories: [changed] };
  const overview = HtmlScene.start(RepositoryPanel, { ...props, fleet: snapshot, selection: null });
  overview
    .loaded("session", admin)
    .loaded("runs", { active: [], latest: [], activeBatches: [] })
    .click(button(/shop.*studio/))
    .emitted(PanelEvents.Selected({ ...selection, summarySection: "changed" }));

  overview.props({ ...props, fleet: snapshot, selection: null, hidden: [repository.key] });
  assert.equal(overview.query(button(/shop.*studio/)), undefined);
  assert.equal(overview.query(Locator.text("Everything is committed and up to date.")), undefined);

  const across = HtmlScene.start(RepositoryPanel, {
    ...props,
    fleet: snapshot,
    selection: { ...selection, machine: null },
  });

  across
    .loaded("session", admin)
    .loaded("runs", { active: [], latest: [], activeBatches: [] })
    .expectMount(focusPanel({ target: "Heading" }))
    .click(button(/studio/))
    .emitted(PanelEvents.Selected(selection));
  assert(across.query(Locator.text("Default branch")));
  across.click(button("Close")).emitted(PanelEvents.Closed());
});

test("removed repositories explain the missing selection and only admins can follow an archived one", () => {
  const scene = HtmlScene.start(RepositoryPanel, {
    ...props,
    fleet: { ...fleet, repositories: [] },
  });

  assert(scene.query(Locator.text("Repository not found")));

  const archived = HtmlScene.start(RepositoryPanel, {
    ...props,
    fleet: { ...fleet, repositories: [], archive: [repository] },
  });

  const link = HtmlLocator.role("link", { name: "See the archive" });
  assert(archived.query(Locator.text("Repository archived")));
  assert.equal(archived.query(link), undefined);
  archived.loaded("session", admin);
  assert.equal(archived.get(link).attrs?.href, "/repos/archive");
});

test(
  "checkout tabs and breadcrumbs report the route changes to the page",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RepositoryPanel, props);
      yield* play.click(button(/^feature/));
      assert.equal(play.root.get(HtmlLocator.role("tabpanel")).attrs?.tabindex, undefined);
      yield* play.focus(HtmlLocator.role("tab", { name: "Working trees" }));
      yield* play.press("ArrowRight");
      yield* play.click(button("shop"));
      yield* play.click(button("Close"));
      assert.deepEqual(play.root.emitted, [
        PanelEvents.ChosePath({ path: featureCheckout.path }),
        PanelEvents.ChoseTab({ tab: "about" }),
        PanelEvents.Selected({ repository: repository.key, machine: null }),
        PanelEvents.Closed(),
      ]);
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "About shows the clone and worktree folders instead of checkout actions",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RepositoryPanel, { ...props, tab: "about" });
      yield* play.expect(Locator.text("Matches this machine's last fetch")).toExist();
      yield* play.expect(Locator.text("shop-feature")).toExist();
      assert.equal(play.root.query(button("Fetch")), undefined);
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "an unconfirmed fetch shows the hub's warning and leaves the action available for manual retry",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* playWithToasts((h) => RepositoryPanel(h, { props }));
      yield* play.click(button("Fetch"));
      yield* play.expect(Locator.text(new HubRequestUnconfirmed({}).message)).toExist();
      assert.equal(play.root.get(button("Fetch")).attrs?.disabled, undefined);
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "linked-only clones support tidy and discard through the linked checkout",
  testEffect(() =>
    Effect.gen(function* () {
      const linked = {
        ...repository,
        checkouts: [
          {
            machineId: machine.id,
            checkout: checkoutWith(
              { ...mainGit, untracked: { items: ["todo"], total: 1 } },
              featureCheckout.path,
              featureCheckout.worktree,
            ),
          },
        ],
      };

      const play = yield* HtmlPlay.make(RepositoryPanel, {
        ...props,
        fleet: { ...fleet, repositories: [linked] },
      });

      yield* play.expect(Locator.text("local", { exact: true })).toExist();
      yield* play.expect(button("Tidy branches…")).toExist();
      yield* play.expect(button("Delete local…")).toExist();
      yield* play.click(button("More actions for this checkout"));
      assert.equal(play.root.get(button("Discard changes…")).attrs?.disabled, undefined);
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "a selected parked branch stops being deletable when cleanup settings start ignoring it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RepositoryPanel, props);
      const local = HtmlLocator.role("checkbox", { name: /^local/ });
      yield* play.click(button("Delete local…"));
      yield* play.expect(button("Delete 1 branch")).toExist();
      assert(HtmlLocator.checked(play.root.get(local)));
      play.root.setProps({
        ...props,
        fleet: { ...fleet, cleanup: { ignoredBranches: ["local"] } },
      });
      yield* play.expect(local).toBeAbsent();
      assert.equal(play.root.get(button("Delete 0 branches")).attrs?.disabled, "");
      yield* play.click(button("Cancel"));
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "cancelling a discard restores focus to the checkout menu",
  testEffect(() =>
    Effect.gen(function* () {
      const changed = checkoutWith({ ...mainGit, untracked: { items: ["new-file"], total: 1 } });

      const play = yield* HtmlPlay.make(RepositoryPanel, {
        ...props,
        fleet: {
          ...fleet,
          repositories: [
            { ...repository, checkouts: [{ machineId: machine.id, checkout: changed }] },
          ],
        },
      });

      const trigger = button("More actions for this checkout");
      yield* play.click(trigger);
      yield* play.click(button("Discard changes…"));
      yield* play.expect(Locator.text("new-file")).toExist();
      yield* play.click(button("Cancel"));
      yield* play.expect(trigger).toBeFocused();
      assert.equal(play.root.query(HtmlLocator.role("dialog")), undefined);
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "expanding a capped stash list reveals the last reported stash and counts the ones still missing",
  testEffect(() =>
    Effect.gen(function* () {
      const items = Array.from({ length: 10 }, (_, index) => ({
        index,
        message: `Change ${index}`,
        sha: `tip-${index}`,
      }));

      const checkout = checkoutWith({ ...mainGit, stashes: { items, total: 12 } });

      const play = yield* HtmlPlay.make(RepositoryPanel, {
        ...props,
        fleet: {
          ...fleet,
          repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout }] }],
        },
      });

      const last = button(/^Drop stash 9,/);
      yield* play.expect(last).toBeAbsent();
      yield* play.click(button("Show 2 more stashes"));
      yield* play.expect(last).toExist();
      yield* play.expect(Locator.text("2 more stashes not listed")).toExist();
      yield* play.click(last);
      assert(play.root.query(button("Drop 1 stash")));
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "a summary section stays expanded after a repository opened from it closes",
  testEffect(() =>
    Effect.gen(function* () {
      const checkout = checkoutWith({ ...mainGit, untracked: { items: ["todo"], total: 1 } });

      const repositories = Array.from({ length: 9 }, (_, index) => ({
        ...repository,
        key: RepositoryKey.make(`remote:github.com/pond/shop-${index}`),
        label: `shop-${index}`,
        checkouts: [{ machineId: machine.id, checkout }],
      }));

      const Page = Html.component({
        name: "TestSummaryPage",
        model: Schema.NullOr(RepositorySelection),
        message: PanelEvents,
      }).make({
        init: () => null,
        update: ($, event) =>
          event._tag === "Selected"
            ? $.set({ repository: event.repository, machine: event.machine })
            : $.set(null),
        view: (h, opened) =>
          RepositoryPanel(h, {
            key: "panel",
            props: {
              ...props,
              fleet: { ...fleet, repositories },
              selection: opened,
              summary: opened === null,
            },
            onEmit: (event) => event,
          }),
      });

      const play = yield* HtmlPlay.make(Page, {});
      const last = button(/^shop-8.*1 changed file/);

      yield* play.expect(last).toBeAbsent();
      yield* play.click(button("Show 1 more repository"));
      yield* play.click(last);
      yield* play.expect(last).toBeAbsent();
      yield* play.click(button("Close"));
      assert(play.root.query(last));
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "a signed-in user can run Git actions but cannot discard, tidy or drop stashes",
  testEffect(() =>
    Effect.gen(function* () {
      const checkout = checkoutWith({
        ...mainGit,
        untracked: { items: ["modified"], total: 1 },
        stashes: { items: [{ index: 0, message: "WIP", sha: "abc" }], total: 1 },
      });

      const play = yield* HtmlPlay.make(RepositoryPanel, {
        ...props,
        fleet: {
          ...fleet,
          repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout }] }],
        },
      });

      yield* play.expect(button("Fetch")).toExist();
      yield* play.expect(button("Stash")).toExist();
      yield* play.expect(Locator.text("WIP")).toExist();
      assert.equal(
        play.root.query(
          button(
            /^(More actions for this checkout|Tidy branches|Delete |Drop |Remove the worktree)/,
          ),
        ),
        undefined,
      );
    }).pipe(
      Effect.provide(
        Layer.merge(
          layer,
          CurrentSession.toLayer(() =>
            Stream.make({
              ...admin,
              _tag: "SignedIn",
              methods: { passwords: true, provider: null, tailscale: null },
              user: { ...account, role: "user" },
            }),
          ),
        ),
      ),
    ),
  ),
);

test(
  "a staged deletion and its untracked replacement are both visible",
  testEffect(() =>
    Effect.gen(function* () {
      const checkout = checkoutWith({
        ...mainGit,
        changed: {
          items: [{ path: "report.txt", originalPath: null, staged: "D", unstaged: "." }],
          total: 1,
        },
        untracked: { items: ["report.txt"], total: 1 },
      });

      const play = yield* HtmlPlay.make(RepositoryPanel, {
        ...props,
        fleet: {
          ...fleet,
          repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout }] }],
        },
      });

      assert(play.root.query(Locator.attr("title", "deleted, staged")));
      yield* play.expect(Locator.attr("title", "untracked")).toExist();
    }).pipe(Effect.provide(layer)),
  ),
);

test(
  "Archive updates the move preview until the linked worktree changes main checkout",
  testEffect(() =>
    Effect.gen(function* () {
      const selected = { ...props, path: featureCheckout.path };
      const play = yield* HtmlPlay.make(RepositoryPanel, selected);
      yield* play.click(button("More actions for this checkout"));
      yield* play.click(button("Archive…"));
      assert(play.root.query(button("Archive")));

      const scan = (main: typeof featureCheckout) => {
        const linked = {
          ...featureCheckout,
          worktree: { _tag: "Linked", mainPath: main.path },
        } as const;

        const checkouts = [main, linked].map((checkout) => ({ machineId: machine.id, checkout }));
        play.root.setProps({
          ...selected,
          fleet: {
            ...fleet,
            machines: [{ ...machine, archiveFolder: "~/Archive" }],
            repositories: [{ ...repository, checkouts }],
          },
        });
      };

      const worktrees = [
        ...mainGit.worktrees,
        { path: "/work/new", branch: "new", state: "Present" } as const,
      ];

      scan(checkoutWith({ ...mainGit, worktrees }));
      yield* play.expect(Locator.text("/Users/dev/Archive/new")).toExist();

      scan(checkoutWith(mainGit, "/work/other"));
      yield* play.expect(button("More actions for this checkout")).toExist();
      yield* play.expect(button("Archive")).toBeAbsent();
    }).pipe(Effect.provide(layer)),
  ),
);
