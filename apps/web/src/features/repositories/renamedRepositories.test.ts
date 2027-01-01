import { HtmlScene, HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { keepTabInView } from "#/ui/PageTabs.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import { watchShown } from "#/ui/watchShown.ts";
import { BatchId, RunId, type ActionRun } from "@fleetfrog/protocol/domain/activity";
import { cloneSource } from "@fleetfrog/protocol/domain/cloneDestination";
import { githubClone } from "@fleetfrog/protocol/domain/github";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultGridColumns, defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import {
  unsavedRepositoryLayout,
  defaultRepositoryLayout as layout,
  RepositoryGroupId,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { pullTargets } from "../actions/actionAvailability.ts";
import { checkoutWith, mainGit, checkout, fleet, machine } from "../actions/testActionTargets.ts";
import { cellFor } from "./cellSummary.ts";
import { applyGridEdit } from "./gridLayout.ts";
import { CellPanel, PanelEvents } from "./panel/CellPanel.ts";
import { focusPanel } from "./panel/PanelHeader.ts";
import { RepositoryPanel } from "./panel/RepositoryPanel.ts";
import {
  cloneRepository,
  formerNames,
  originalFleet,
  renamedKeys,
  renamedRepositories,
  rowFor,
  rowKeys,
  rowLayout,
} from "./renamedRepositories.ts";
import { RepositoriesPage } from "./RepositoriesPage.ts";
import { RepositoryActionMenu } from "./RepositoryActionMenu.ts";
import { rowScope } from "./repositoryBatch.ts";
import { repositoryMatches } from "./repositoryFilter.ts";
import { RepositoryGrid } from "./RepositoryGrid.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

function copy(path: string, renamedTo?: string, id = "same") {
  const { repository, url } = githubClone(path);
  const { key, identity, name } = repository;

  return {
    ...repository,
    label: name,
    github: {
      key,
      repositoryId: id,
      onlyOwn: false,
      pullRequests: [],
      readAt: machine.pairedAt,
      ...(renamedTo && { renamedTo }),
    },
    checkouts: [
      {
        machineId: machine.id,
        checkout: {
          ...checkout,
          identity,
          originUrl: url,
          path: `/work/${name}`,
          directoryName: name,
        },
      },
    ],
  } satisfies Repository;
}

const current = copy("acme/shop");
const old = copy("acme/store", "Acme/Shop");
const snapshot = { ...fleet, repositories: [old, current] };
const grid = renamedRepositories(snapshot, layout);
const row = grid.repositories[0];
const aliases = renamedKeys(grid.repositories);

const first = {
  id: RepositoryGroupId.make("00000000-0000-4000-8000-000000000001"),
  name: "First",
  repositories: [old.key],
};

const second = {
  id: RepositoryGroupId.make("00000000-0000-4000-8000-000000000002"),
  name: "Second",
  repositories: [current.key],
};

const split = { ...layout, groups: [first, second], pinned: [old.key] };

test("both names need readable GitHub confirmation for the same owner and repository", () => {
  const { github, ...unread } = current;
  const { repositoryId, ...unconfirmed } = github;

  const transferred = {
    ...current,
    checkouts: current.checkouts.map((entry) => ({
      ...entry,
      checkout: { ...entry.checkout, githubTransferred: true as const },
    })),
  };

  for (const repositories of [
    [old],
    [current],
    [old, unread],
    [old, { ...current, github: unconfirmed }],
    [old, transferred],
    [old, copy("acme/shop", undefined, "reused")],
    [copy("another/store", "acme/shop"), current],
    [copy("acme/store"), current],
  ]) {
    const input = { ...fleet, repositories };
    assert.equal(renamedRepositories(input, layout), input);
  }

  assert.equal(grid.repositories.length, 1);
  assert(row);
  assert.equal(row.key, current.key);
  assert.equal(rowFor(grid, old.key), row);
  assert.deepEqual(formerNames(row), ["store"]);
  assert(repositoryMatches({ repository: row, filter: "all", query: "Store" }));
  assert(!repositoryMatches({ repository: current, filter: "all", query: "store" }));
});

test("pull and fetch span both names while clone uses the requested remote", () => {
  assert(row);
  assert.deepEqual(rowKeys(row), [current.key, old.key]);
  const scope = rowScope(row);
  assert.deepEqual(scope, {
    _tag: "Repositories",
    groupName: "shop",
    repositoryKeys: [current.key, old.key],
  });
  assert.deepEqual(
    pullTargets(originalFleet(grid), scope).map((target) => [
      target.repository.key,
      target.checkout.path,
    ]),
    [
      [old.key, "/work/store"],
      [current.key, "/work/shop"],
    ],
  );

  for (const repo of [old, current]) {
    const source = cloneRepository(grid, repo.key);
    assert(source);
    assert.equal(cloneSource(source), cloneSource(repo));
  }
});

function change(edit: Parameters<typeof applyGridEdit>[1], source: RepositoryLayout = split) {
  const result = applyGridEdit(source, edit, aliases);
  assert("groups" in result);

  return result;
}

test("hiding one name earlier keeps its copies separate even during search", () => {
  for (const key of [old.key, current.key]) {
    const hidden = { ...layout, hidden: [key] };
    assert.equal(renamedRepositories(snapshot, hidden), snapshot);
  }

  const hidden = change({ _tag: "Hide", key: current.key, hidden: true });
  assert.deepEqual(hidden.hidden, [current.key, old.key]);
  assert.equal(renamedRepositories(snapshot, hidden).repositories.length, 1);
  assert.deepEqual(change({ _tag: "Hide", key: current.key, hidden: false }, hidden).hidden, []);
});

test("either pin counts and the current name decides between groups until the next move", () => {
  const displayed = rowLayout(split, grid.repositories);
  assert.deepEqual(displayed.pinned, [current.key]);
  assert.deepEqual(displayed.groups, [{ ...first, repositories: [] }, second]);
  assert.deepEqual(rowLayout({ ...split, groups: [first] }, grid.repositories).groups, [
    { ...first, repositories: [current.key] },
  ]);
  assert.deepEqual(change({ _tag: "Pin", key: current.key, pinned: false }).pinned, []);
  const together = change({ _tag: "Move", key: current.key, groupId: first.id });
  assert.deepEqual(
    together.groups.map((group) => group.repositories),
    [[current.key, old.key], []],
  );

  const dropped = change({
    _tag: "Drop",
    repository: current,
    id: "pinned",
    section: { _tag: "Pinned" },
  });

  assert(dropped.pinned.includes(old.key) && dropped.pinned.includes(current.key));

  const cleared = change({
    _tag: "Display",
    groups: {
      expected: displayed.groups,
      next: displayed.groups.map((group) => ({ ...group, repositories: [] })),
    },
  });

  assert.deepEqual(
    cleared.groups.map((group) => group.repositories),
    [[], []],
  );
  assert.deepEqual(change({ _tag: "Delete", id: second.id }).groups, [
    { ...first, repositories: [] },
  ]);
});

test("an old link opens that checkout and can switch to the other copy on the same machine", () => {
  assert(row);

  const panel = HtmlScene.start(CellPanel, {
    fleet: grid,
    repository: row,
    selectedKey: old.key,
    machine,
    receivedAt: machine.pairedAt,
    path: null,
    tab: "working-trees",
  });

  assert(panel.query(HtmlLocator.role("button", { name: "store" })));
  panel
    .expectMount(focusPanel({ target: "Heading" }))
    .click(HtmlLocator.role("button", { name: "Open shop" }))
    .emitted(PanelEvents.Selected({ repository: current.key, machine: machine.id }));
});

function openFromGrid(input: typeof fleet, path?: string) {
  const route = AppRoute.RepositoryGrid({ search: {} });

  return HtmlScene.start(RepositoriesPage, { route })
    .loaded("preferences", defaultPreferences)
    .loaded("hub", { status: "Live", snapshot: { fleet: input, receivedAt: machine.pairedAt } })
    .loaded("layout", layout)
    .loaded("session", {
      _tag: "Open",
      preferences: defaultPreferences,
      repositoryLayout: unsavedRepositoryLayout,
    })
    .expectMount(keepTabInView({ current: "Grid" }))
    .mounted(Locator.attr("data-grid-fit", "rows"), watchOverflow, false)
    .mounted(Locator.attr("data-grid-fit", "summary"), watchOverflow, false)
    .mounted(watchShown({ mark: "narrow" }), false)
    .childEmit(RepositoryGrid, "grid", {
      _tag: "Selected",
      selection: { repository: current.key, machine: machine.id, ...(path && { path }) },
    });
}

test("a new link to a machine with only the former name keeps working without GitHub", () => {
  const opened = openFromGrid({ ...snapshot, repositories: [old, { ...current, checkouts: [] }] });
  assert.match(opened.pending[0]?.command.args, { patch: { repo: old.key, machine: machine.id } });
});

test("Summary returns focus to the selected machine using its original name", () => {
  const changed = {
    ...old,
    checkouts: [
      {
        machineId: machine.id,
        checkout: {
          ...checkoutWith({ ...mainGit, untracked: { items: ["todo"], total: 1 } }),
          identity: old.identity,
        },
      },
    ],
  };

  const combined = renamedRepositories(
    { ...snapshot, repositories: [changed, { ...current, checkouts: [] }] },
    layout,
  );

  const overview = HtmlScene.start(RepositoryPanel, {
    fleet: combined,
    selection: null,
    receivedAt: machine.pairedAt,
    path: null,
    tab: "working-trees",
    summary: true,
  });

  overview
    .loaded("session", {
      _tag: "Open",
      preferences: defaultPreferences,
      repositoryLayout: unsavedRepositoryLayout,
    })
    .loaded("runs", { active: [], latest: [], activeBatches: [] });
  assert.equal(
    overview.get(HtmlLocator.role("button", { name: /shop.*studio/ })).attrs?.[
      "data-summary-selection"
    ],
    `${old.key}|${machine.id}`,
  );
});

const cart = copy("acme/cart", "acme/shop");

const primary = {
  ...cart,
  checkouts: cart.checkouts.map((entry) => ({
    ...entry,
    checkout: {
      ...entry.checkout,
      status: checkoutWith({
        ...mainGit,
        head: { _tag: "Branch", name: "fix-old", upstream: null },
      }).status,
    },
  })),
};

const both = { ...fleet, repositories: [primary, current] };

test("opening the grid cell follows the branch displayed under the former name", () => {
  const combined = renamedRepositories(both, layout).repositories[0];
  assert(combined);
  assert.equal(cellFor(combined, machine.id)?.branch, "fix-old");
  assert.match(openFromGrid(both).pending[0]?.command.args, {
    patch: { repo: primary.key, machine: machine.id },
  });
});

test("a session under the current name opens its folder even when the former name sorts first", () => {
  assert.match(openFromGrid(both, "/work/shop").pending[0]?.command.args, {
    patch: { repo: current.key, machine: machine.id, path: "/work/shop" },
  });
});

test("Across machines opens the copy whose branch it shows", () => {
  const across = HtmlScene.start(RepositoryPanel, {
    fleet: renamedRepositories(both, layout),
    selection: { repository: current.key, machine: null },
    receivedAt: machine.pairedAt,
    path: null,
    tab: "working-trees",
    summary: false,
  })
    .keepPending("session")
    .loaded("runs", { active: [], latest: [], activeBatches: [] })
    .expectMount(focusPanel({ target: "Heading" }));

  assert(across.query(Locator.text("fix-old")));
  across
    .click(HtmlLocator.role("button", { name: /studio.*fix-old/ }))
    .emitted(PanelEvents.Selected({ repository: primary.key, machine: machine.id }));
});

test("a qualified former name still distinguishes repositories with the same name", () => {
  assert(row);
  assert(repositoryMatches({ repository: row, filter: "all", query: "acme/store" }));
  assert(!repositoryMatches({ repository: row, filter: "all", query: "meadow/store" }));
});

test("a closed row menu does not inspect other rows", () => {
  let reads = 0;

  const tools = copy("meadow/tools", undefined, "tools");

  const unrelated = {
    ...tools,
    get key() {
      reads++;

      return tools.key;
    },
  };

  const menu = HtmlScene.start(RepositoryActionMenu, {
    fleet: { ...fleet, repositories: [current, unrelated] },
    repository: current,
    active: false,
  });

  reads = 0;
  menu.loaded("layout", layout);
  assert(menu.query(HtmlLocator.role("button", { name: "Actions for shop" })));
  assert.equal(reads, 0);
});

test("the destination cell shows clone progress and failure from a former name", () => {
  const destination = {
    ...machine,
    id: MachineId.make("aaaaaaaa-0000-4000-8000-000000000002"),
    lastDiscoveryAt: machine.pairedAt,
  };

  const scene = HtmlScene.start(RepositoryGrid, {
    fleet: { ...grid, machines: [machine, destination] },
    columns: defaultGridColumns,
    layout,
    live: true,
    selection: null,
    filter: "all",
    query: "",
    admin: true,
  });

  const clone: ActionRun = {
    id: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
    batchId: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
    machineId: destination.id,
    machineName: "target",
    repositoryKey: old.key,
    repositoryName: old.name,
    path: "/work/store",
    request: {
      _tag: "Clone",
      url: "https://github.com/acme/store.git",
      destination: "/work/store",
    },
    state: { _tag: "Running", startedAt: machine.pairedAt, progress: null },
  };

  scene.loaded("runs", { active: [clone], latest: [], activeBatches: [] });
  assert(scene.query(Locator.text("Cloning")));
  scene.loaded("runs", {
    active: [],
    latest: [
      {
        ...clone,
        state: {
          _tag: "Finished",
          startedAt: null,
          finishedAt: machine.pairedAt,
          outcome: { _tag: "MachineOffline" },
        },
      },
    ],
    activeBatches: [],
  });
  assert(scene.query(Locator.text("Clone failed")));
});
