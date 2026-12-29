import { Effect, Layer, Option, Queue, Stream, SubscriptionRef } from "effect";
import { HtmlLocator, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { LiveFleet, LiveRuns, Hub } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { BatchId, RunId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkoutWith, fleet, machine, mainGit } from "../../actions/testActionTargets.ts";
import { testPreferences } from "../../fleet/testFleet.ts";
import { phoneWidth } from "../../overview/phoneDetails.ts";
import {
  CurrentLayout,
  RepositoryLayoutService,
} from "../../repositories/RepositoryLayoutService.ts";
import { orchard } from "../../sessions/testSessions.ts";
import { openProjectTab } from "../testProjectTab.ts";
import { ProjectRepositories } from "./ProjectRepositories.ts";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { Project } from "@fleetfrog/protocol/projects";

import type { ProjectRoute } from "../projectSelection.ts";

const studio: Machine = { ...machine, lastDiscoveryAt: machine.pairedAt };

const garage: Machine = {
  ...studio,
  id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  customName: "garage",
};

function repositoryWith(name: string, git: GitStatus, machines: ReadonlyArray<Machine>) {
  const identity = { _tag: "Remote" as const, host: "github.com", path: `acme/${name}` };

  return {
    key: RepositoryKey.make(`remote:github.com/acme/${name}`),
    identity,
    name,
    label: name,
    checkouts: machines.map(({ id }) => ({
      machineId: id,
      checkout: {
        ...checkoutWith(git, `/work/${name}`),
        identity,
        directoryName: name,
        originUrl: `https://github.com/acme/${name}.git`,
      },
    })),
  } satisfies Repository;
}

const clean = repositoryWith("clean", mainGit, [machine, garage]);

const edited = repositoryWith(
  "edited",
  { ...mainGit, untracked: { items: ["notes.txt"], total: 1 } },
  [garage],
);

const repositories = [clean, edited];

const project: Project = {
  projectId: orchard,
  name: "Orchard",
  revision: 1,
  references: [],
  links: repositories.map(({ key }) => ({
    linkId: key,
    key,
    purpose: "",
    revision: 1,
    copies: [],
  })),
};

const openRepositories = Effect.fnUntraced(function* ({
  search = {},
  shown = project,
  inventory = repositories,
  runs = { active: [], activeBatches: [], latest: [] },
}: {
  readonly search?: ProjectRoute["search"];
  readonly shown?: Project;
  readonly inventory?: ReadonlyArray<Repository>;
  readonly runs?: RunsSnapshot;
}) {
  const dashboard = yield* testDashboard;
  const preferences = yield* testPreferences;

  const live = (scanned: ReadonlyArray<Repository>) => ({
    status: "Live" as const,
    snapshot: {
      fleet: { ...fleet, machines: [studio, garage], repositories: scanned },
      receivedAt: machine.pairedAt,
    },
  });

  const state = yield* SubscriptionRef.make(live(inventory));

  const { play, history } = yield* openProjectTab(
    Layer.mergeAll(
      preferences.layer,
      Layer.mock(Hub, dashboard.hub),
      LiveFleet.toLayer(() => SubscriptionRef.changes(state)),
      LiveRuns.toLayer(() => Stream.make(runs)),
      CurrentSession.toLayer(() => Stream.never),
      CurrentLayout.toLayer(() => Stream.make(unsavedRepositoryLayout.layout)),
      Layer.mock(RepositoryLayoutService, {}),
    ),
    { tab: "repositories", ...search },
    (h, route) => ProjectRepositories(h, { props: { project: shown, route, blocked: false } }),
  );

  return {
    play,
    history,
    requests: dashboard.requests,
    preferences,
    rescan: (scanned: ReadonlyArray<Repository>) => SubscriptionRef.set(state, live(scanned)),
  };
});

const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

test(
  "project Repos previews and saves the shared machine order and visibility without changing the sort",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* openRepositories({});

      const headings = () =>
        play.root.all(HtmlLocator.role("columnheader")).map((h) => Locator.textOf(h).split(",")[0]);

      assert.deepEqual(headings(), ["Repo", "studio", "garage"]);
      yield* play.click(button("View options"));
      assert.equal(play.root.get(button("Reset view")).attrs?.["aria-disabled"], "true");
      yield* play.click(button("Move garage"));
      yield* play.click(button("Move studio"));
      yield* play.click(button("Preview"));
      assert.deepEqual(headings(), ["Repo", "garage", "studio"]);
      assert.equal(yield* Queue.size(preferences.saves), 0);
      yield* play.click(button("Back to options"));
      yield* play.click(HtmlLocator.role("checkbox", { name: "studio" }));
      yield* play.click(button("Apply"));
      assert.deepEqual(headings(), ["Repo", "garage"]);
      assert.deepEqual(yield* Queue.take(preferences.saves), {
        gridColumns: { columnOrder: [garage.id, studio.id], hiddenColumns: [studio.id] },
      });
      yield* play.click(button("View options"));
      yield* play.click(button("Show all"));
      yield* play.click(button("Cancel"));
      assert.deepEqual(headings(), ["Repo", "garage"]);
      assert.equal(yield* Queue.size(preferences.saves), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "hiding a column keeps an order saved elsewhere while View was open",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* openRepositories({});
      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("checkbox", { name: "studio" }));
      const columnOrder = [garage.id, studio.id];
      yield* SubscriptionRef.update(preferences.state, (state) => ({
        ...state,
        gridColumns: { ...state.gridColumns, columnOrder },
      }));
      yield* TestHost.settle;
      yield* play.click(button("Apply"));
      assert.deepEqual(yield* Queue.take(preferences.saves), {
        gridColumns: { hiddenColumns: [studio.id] },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "phone Filters counts every state and All clears the active badge",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);

      const { play } = yield* openRepositories({});
      yield* play.click(button("Filters"));
      const all = button(/^All\s*2$/);
      const changes = button(/^Has changes\s*1$/);
      yield* play.expect(button(/^Out of sync\s*0$/)).toExist();
      assert.equal(play.root.get(all).attrs?.["aria-pressed"], "true");
      yield* play.click(changes);
      yield* TestHost.settle;
      yield* play.expect(button("Filters, 1 active")).toExist();
      yield* play.expect(link("clean")).toBeAbsent();
      yield* play.click(all);
      yield* TestHost.settle;
      yield* play.expect(button("Filters")).toExist();
      yield* play.expect(link("clean")).toExist();
      assert.equal(play.root.get(all).attrs?.["aria-pressed"], "true");
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "phone Actions offers Fetch and Pull for the filtered project repos and closes after Fetch",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);

      const { play, requests } = yield* openRepositories({ search: { filter: "changes" } });
      yield* play.expect(button("Fetch 1 repo")).toBeAbsent();
      yield* play.expect(button("Pull 1 repo…")).toBeAbsent();
      yield* play.click(button("Actions"));
      yield* play.expect(button("Pull 1 repo…")).toExist();
      yield* play.click(button("Fetch 1 repo"));
      const { payload } = yield* Queue.take(requests);
      assert.match(payload, {
        request: {
          _tag: "Fetch",
          scope: { _tag: "Repositories", groupName: "Orchard", repositoryKeys: [edited.key] },
        },
      });
      yield* play.expect(button("Fetch 1 repo")).toBeAbsent();
      yield* TestMediaQueries.set(phoneWidth, false);
      yield* TestHost.settle;
      yield* play.expect(button("Pull 1 repo…")).toExist();
      yield* play.expect(button("Actions")).toBeAbsent();
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "a filter is in the address, and Fetch acts on the repositories it shows",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history, requests } = yield* openRepositories({});

      assert(play.root.query(link("clean")));
      assert(play.root.query(button("Fetch 2 repos")));

      yield* play.click(button(/^Has changes/u));
      yield* TestHost.settle;

      assert.equal(history.entries().length, 2);
      assert.match(history.entries()[1], /filter=changes/);
      assert.equal(play.root.query(link("clean")), undefined);
      assert(play.root.query(link("edited")));

      yield* play.click(button("Fetch 1 repo"));
      const { payload } = yield* Queue.take(requests);

      assert.match(payload, {
        request: {
          _tag: "Fetch",
          scope: { _tag: "Repositories", groupName: "Orchard", repositoryKeys: [edited.key] },
        },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const copyOn = (name: RegExp) =>
  Locator.inside(HtmlLocator.role("navigation", { name: "Copies" }), link(name));

const copy = (name: string) => HtmlLocator.role("region", { name });

test(
  "copy links and the return to Repos keep the search, filter and sort",
  testEffect(() =>
    Effect.gen(function* () {
      const list = { filter: "changes", q: "edit", repoSort: "name" } as const;
      const { play } = yield* openRepositories({ search: { repo: edited.key, ...list } });

      assert(play.root.query(copy("edited on garage")));
      assert.equal(play.root.get(copyOn(/garage/)).attrs?.["aria-current"], "page");

      const { href } = play.root.get(copyOn(/studio/)).attrs ?? {};
      const { searchParams } = new URL(String(href), "https://hub.example.test");

      assert.deepEqual(Object.fromEntries(searchParams), {
        tab: "repositories",
        ...list,
        repo: "remote:github.com/acme/edited",
        machine: machine.id,
      });

      const back = Option.getOrThrow(
        AppRoute.parse(play.root.get(link("Repos")).attrs?.href ?? ""),
      );

      assert.deepEqual(back.search, { tab: "repositories", ...list });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an address that names a machine the fleet no longer has shows no other machine's copy",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openRepositories({
        search: {
          repo: clean.key,
          machine: MachineId.make("cccccccc-0000-4000-8000-000000000000"),
        },
      });

      assert(play.root.query(Locator.text("That copy isn't available. Choose another.")));
      assert.equal(play.root.query(HtmlLocator.role("region", { name: /^clean on / })), undefined);
      assert.equal(play.root.get(copyOn(/garage/)).attrs?.["aria-current"], undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a machine without the repository offers to clone it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openRepositories({
        search: { repo: edited.key, machine: machine.id },
      });

      const clone = Locator.inside(copy("edited on studio"), button("Clone to studio"));

      assert(play.root.query(clone));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a repository without copies says when they're in the archive",
  testEffect(() =>
    Effect.gen(function* () {
      const archivedCopy = {
        machineId: machine.id,
        machine: "studio",
        path: "/archive/retired",
        worktree: null,
        branch: "main",
        archived: true,
        online: true,
        observedAt: "2026-07-01T00:00:00.000Z",
        state: null,
      };

      const linkTo = (name: string, copies: Project["links"][number]["copies"]) => ({
        linkId: name,
        key: `remote:github.com/acme/${name}`,
        purpose: "",
        revision: 1,
        copies,
      });

      const { play } = yield* openRepositories({
        shown: { ...project, links: [linkTo("retired", [archivedCopy]), linkTo("lost", [])] },
      });

      const rows = play.root.all(HtmlLocator.role("rowheader")).map(Locator.textOf);

      assert.deepEqual(rows, ["retiredOnly in the archive", "lostNo copies found"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const behind = {
  ...mainGit,
  head: {
    _tag: "Branch",
    name: "main",
    upstream: { name: "origin/main", ahead: 0, behind: 1, gone: false },
  },
} satisfies GitStatus;

test(
  "Pull keeps the repositories it opened with when one leaves the filter",
  testEffect(() =>
    Effect.gen(function* () {
      const waiting = repositoryWith("clean", behind, [machine]);
      const other = repositoryWith("edited", behind, [machine]);

      const { play, requests, rescan } = yield* openRepositories({
        search: { filter: "out-of-sync" },
        inventory: [waiting],
      });

      yield* play.click(button("Pull 1 repo…"));
      yield* rescan([repositoryWith("clean", mainGit, [machine]), other]);
      yield* play.expect(button("Pull 1 repo…")).toExist();
      yield* rescan([waiting, other]);
      yield* play.expect(button("Pull 2 repos…")).toExist();
      yield* play.click(button("Pull 1 checkout"));
      const { payload } = yield* Queue.take(requests);

      assert.match(payload, { request: { scope: { repositoryKeys: [waiting.key] } } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a machine whose first clone failed gets a column that says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openRepositories({
        inventory: [edited],
        runs: {
          active: [],
          activeBatches: [],
          latest: [
            {
              id: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
              batchId: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
              machineId: machine.id,
              machineName: "studio",
              repositoryKey: edited.key,
              repositoryName: edited.name,
              path: "/work/edited",
              request: {
                _tag: "Clone",
                url: "https://github.com/acme/edited.git",
                destination: "/work/edited",
              },
              state: {
                _tag: "Finished",
                startedAt: null,
                finishedAt: machine.pairedAt,
                outcome: { _tag: "MachineOffline" },
              },
            },
          ],
        },
      });

      assert(play.root.query(link(/^edited on studio.*Clone failed$/)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "returning to Repos restores the search, batch scope and chosen order",
  testEffect(() =>
    Effect.gen(function* () {
      const { play: initial, history } = yield* openRepositories({});
      const rows = HtmlLocator.role("rowheader");
      const search = HtmlLocator.role("searchbox", { name: "Search repositories" });
      assert.deepEqual(initial.root.all(rows).map(Locator.textOf), ["edited", "clean"]);
      yield* initial.click(button("View options"));
      yield* initial.click(HtmlLocator.role("radio", { name: /^Name/ }));
      yield* initial.click(button("Apply"));
      yield* initial.type(search, " CLE ");
      assert.deepEqual(initial.root.all(rows).map(Locator.textOf), ["clean"]);
      yield* initial.expect(button("Fetch 1 repo")).toExist();
      const route = Option.getOrThrow(AppRoute.parse(history.entries().at(-1) ?? ""));

      const detail = Option.getOrThrow(
        AppRoute.parse(initial.root.get(link("clean")).attrs?.href ?? ""),
      );

      assert.deepEqual(detail.search, { ...route.search, repo: clean.key });
      assert(route._tag === "Project");
      const { play } = yield* openRepositories({ search: route.search });
      yield* play.expect(search).toHaveValue(" CLE ");
      yield* play.expect(button("Fetch 1 repo")).toExist();
      yield* play.click(button("Clear the search"));
      yield* play.expect(search).toBeFocused();
      assert.deepEqual(play.root.all(rows).map(Locator.textOf), ["clean", "edited"]);
      yield* play.focus(link("edited"));
      yield* play.press("ContextMenu");
      const open = HtmlLocator.role("menuitem", { name: "Open in new tab" });
      assert.equal(play.root.get(open).attrs?.href, play.root.get(link("edited")).attrs?.href);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
