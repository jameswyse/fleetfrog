import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlScene, HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed, LiveRuns } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { keepTextMenu } from "#/ui/keepTextMenu.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import { BatchId, RunId, type ActionRun } from "@fleetfrog/protocol/domain/activity";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkout,
  checkoutWith,
  featureCheckout,
  mainGit,
  fleet,
  machine,
  repository,
} from "../actions/testActionTargets.ts";
import { draggedHeading } from "../groups/groupDrag.ts";
import { TrackGridDrag } from "./gridDrag.ts";
import { keepGridFocusVisible } from "./gridFocus.ts";
import { EditGrid } from "./gridLayout.ts";
import { GroupDialog } from "./GroupDialog.ts";
import { machineHeadings } from "./machineColumns.ts";
import { RepositoryGrid } from "./RepositoryGrid.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";
import { testLayoutDashboard } from "./testLayoutDashboard.ts";

import type { Component } from "effect/ui";

const group = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000008"),
  name: "Work",
  repositories: [],
};

const other = {
  ...group,
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000009"),
  name: "Tools",
};

const layout = { ...defaultRepositoryLayout, groups: [group, other] };

const props = {
  columns: defaultGridColumns,
  fleet,
  layout,
  live: true,
  selection: null,
  filter: "all" as const,
  query: "",
  admin: true,
};

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const shop = button("shop");
const work = button(/^Work/);

const cell = Locator.attr("data-cell", "0:1");
const selection = { repository: repository.key, machine: machine.id };

const startGrid = (initial: Component.Props<typeof RepositoryGrid>) =>
  HtmlScene.start(RepositoryGrid, initial)
    .keepPending("runs")
    .expectMount(TrackGridDrag())
    .expectMount(watchOverflow())
    .expectMount(keepGridFocusVisible())
    .expectMount(keepTextMenu());

test("compact headings distinguish machines even when short names and initials collide", () => {
  const labels = [
    "Ash",
    "Build runner staging",
    "Build runner south",
    "BRS",
    "#2",
    "Workstation",
    "workshop",
  ];

  const headings = machineHeadings(labels).map(({ short }) => short);

  assert.equal(headings[0], "Ash");
  assert.equal(headings[3], "BRS");
  assert.equal(headings[4], "#2");
  assert.equal(new Set(headings).size, labels.length);
});

test("matching full machine names keep their column numbers even when there is room", () => {
  assert.deepEqual(machineHeadings(["Mac Studio", "Mac Studio", "nas", "nas"]), [
    { full: "Mac Studio #1", short: "#1" },
    { full: "Mac Studio #2", short: "#2" },
    { full: "nas #3", short: "#3" },
    { full: "nas #4", short: "#4" },
  ]);
});

test("numbered machines keep the whole number in the compact heading", () => {
  assert.deepEqual(
    machineHeadings(["tower", "Desk 1", "Desk 10", "Desk 100"]).map(({ short }) => short),
    ["tower", "D1", "D10", "D100"],
  );
});

test("machine columns follow the saved order, skip hidden machines and include new ones", () => {
  const second = { ...machine, id: MachineId.make("aaaaaaaa-0000-4000-8000-000000000002") };
  const hidden = { ...machine, id: MachineId.make("aaaaaaaa-0000-4000-8000-000000000003") };
  const added = { ...machine, id: MachineId.make("aaaaaaaa-0000-4000-8000-000000000004") };

  const shown = {
    ...props,
    fleet: { ...fleet, machines: [machine, second, hidden, added] },
    columns: { hiddenColumns: [hidden.id], columnOrder: [second.id, machine.id, hidden.id] },
  };

  const scene = startGrid(shown);

  scene.mounted(watchOverflow, true);
  assert(
    scene.query(
      Locator.attr(
        "title",
        "Clean and up to date\ncurrent, not the default branch · 6 branches · 1 worktree",
      ),
    ),
  );

  for (const [index, target] of [second, machine, added].entries()) {
    scene.click(Locator.attr("data-cell", `0:${index + 1}`)).emitted({
      _tag: "Selected",
      selection: { repository: repository.key, machine: target.id },
    });
  }

  assert.equal(scene.query(Locator.attr("data-cell", "0:4")), undefined);
  scene.props({ ...shown, selection });
  scene
    .keydown(cell, "End")
    .expectDefaultPrevented()
    .emitted({ _tag: "Selected", selection: { repository: repository.key, machine: added.id } });
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene
    .keydown(Locator.attr("data-cell", "0:3"), "Home")
    .expectDefaultPrevented()
    .emitted({ _tag: "Selected", selection: { repository: repository.key, machine: null } });
});

test("a Sessions cell opens the folder shown for its latest session", () => {
  const latest = {
    session: SessionId.make("45c6a138-eee9-4322-a4bd-b2ca28531175"),
    machine: machine.id,
    folder: featureCheckout.path,
    activeAt: featureCheckout.scannedAt,
    tool: "codex",
    title: "Repair the valve",
  } as const;

  const scene = startGrid({ ...props, sessionOwner: "owner" }).loaded("sessions", {
    _tag: "Ready",
    value: [latest],
  });

  assert(scene.query(Locator.text(latest.title)));
  const target = { ...selection, path: latest.folder };
  scene.click(cell).emitted({ _tag: "Selected", selection: target });
  scene.props({ ...props, sessionOwner: "owner", selection });
  scene
    .keydown(Locator.attr("data-cell", "0:0"), "ArrowRight")
    .expectDefaultPrevented()
    .emitted({ _tag: "Selected", selection: target });
});

test("clicking selects a checkout and arrow keys change the current selection", () => {
  const scene = startGrid(props);
  scene.click(cell).emitted({ _tag: "Selected", selection });
  scene.props({ ...props, selection });
  assert.equal(scene.pending.length, 0);
  assert.equal(scene.get(cell).attrs?.["aria-current"], "true");
  scene
    .keydown(cell, "ArrowLeft")
    .expectDefaultPrevented()
    .emitted({ _tag: "Selected", selection: { ...selection, machine: null } });
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.keydown(cell, "ArrowRight").expectDefaultPrevented();
  assert.equal(scene.pending.length, 0);
  scene.keydown(cell, "Enter").expectIgnored();
});

test("arrows skip collapsed sections and move focus without opening details", () => {
  const docs = {
    ...repository,
    key: RepositoryKey.make("remote:github.com/acme/docs"),
    label: "docs",
  };

  const hidden = {
    ...repository,
    key: RepositoryKey.make("remote:github.com/acme/hidden"),
    label: "hidden",
  };

  const scene = startGrid({
    ...props,
    fleet: { ...fleet, repositories: [repository, hidden, docs] },
    layout: {
      ...layout,
      groups: [
        { ...group, repositories: [repository.key] },
        { ...other, repositories: [hidden.key] },
      ],
      collapsed: ["group:" + other.id],
    },
  });

  assert.equal(scene.query(button("hidden")), undefined);
  scene.keydown(shop, "ArrowDown");
  assert.match(scene.pending[0]?.command.args, { ref: { key: /docs/ } });
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.keydown(button("docs"), "ArrowUp");
  assert.match(scene.pending[0]?.command.args, { ref: { key: /shop/ } });
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.keydown(shop, "ArrowRight");
  assert.match(scene.pending[0]?.command.args, { ref: { key: /aaaaaaaa/ } });
});

test("hiding a pinned repo leaves its pin intact for Hidden and search", () => {
  const saved = { ...layout, pinned: [repository.key], hidden: [repository.key] };
  const scene = startGrid({ ...props, layout: saved });
  assert.equal(scene.query(shop), undefined);
  scene.props({ ...props, layout: saved, filter: "hidden" });
  assert(scene.query(shop));
  scene.expect(button(/^Pinned/)).toBeDisabled();
  scene.props({ ...props, layout: saved, query: "shop" });
  assert(scene.query(shop));
  scene.props(props);
  scene.props({ ...props, filter: "hidden" });
  assert.equal(scene.query(shop), undefined);
});

test("search reveals a collapsed group, disables collapse and distinguishes no matches", () => {
  const grouped = {
    ...layout,
    groups: [{ ...group, repositories: [repository.key] }],
    collapsed: ["group:" + group.id],
  };

  const scene = startGrid({ ...props, layout: grouped });
  assert.equal(scene.query(shop), undefined);
  scene.click(work);
  assert.deepEqual(scene.pending[0]?.command.args, {
    edit: { _tag: "Collapse", id: "group:" + group.id, collapsed: false },
  });
  scene.fail(EditGrid, new HubRequestFailed({ message: "Check your connection" }));
  scene.props({ ...props, layout: grouped, query: "SHOP" });
  scene.expect(work).toBeDisabled();
  assert(scene.query(shop));
  scene.props({ ...props, layout: grouped, query: "nothing" });
  assert(scene.query(Locator.text('No repositories match "nothing".')));
  scene.click(button("Show all repositories")).emitted({ _tag: "ResetFilters", hidden: false });
});

const headingId = (id: string) => Object.values(draggedHeading(id))[0] ?? "";
const place = (list: string) => ({ list, index: 0 });

test("a dragged repository can be pinned from the first column's heading, moved into a group or left where it was", () => {
  const scene = startGrid(props);
  const pinHeading = HtmlLocator.role("columnheader", { name: "Pin to top" });
  const held = { id: repository.key, from: place("rest") };

  assert.equal(scene.query(pinHeading), undefined);
  scene.mounted(TrackGridDrag, { _tag: "Started", ...held });
  assert(scene.query(pinHeading));
  scene
    .mounted(TrackGridDrag, { _tag: "Over", id: held.id, to: place("pinned") })
    .mounted(TrackGridDrag, { _tag: "Dropped", ...held, to: place("pinned") });
  assert.match(scene.pending[0]?.command.args, {
    edit: { _tag: "Drop", id: "pinned", repository: { key: repository.key } },
  });
  scene.resolve(EditGrid, undefined);
  assert.equal(scene.query(pinHeading), undefined);

  scene
    .mounted(TrackGridDrag, { _tag: "Started", ...held })
    .mounted(TrackGridDrag, { _tag: "Dropped", ...held, to: place("group:" + group.id) });
  assert.match(scene.pending[0]?.command.args, {
    edit: { _tag: "Drop", id: "group:" + group.id, repository: { key: repository.key } },
  });
  scene.resolve(EditGrid, undefined);

  scene
    .mounted(TrackGridDrag, { _tag: "Started", ...held })
    .mounted(TrackGridDrag, { _tag: "Dropped", ...held, to: held.from });
  assert.equal(scene.pending.length, 0);
});

test("a dragged group heading takes the place of the group it lands on, and only groups have a place", () => {
  const scene = startGrid(props);
  const held = { id: headingId(group.id), from: place("group:" + group.id) };

  const dropOn = (list: string) =>
    scene
      .mounted(TrackGridDrag, { _tag: "Started", ...held })
      .mounted(TrackGridDrag, { _tag: "Dropped", ...held, to: place(list) });

  dropOn("rest");
  assert.equal(scene.pending.length, 0);
  dropOn("group:" + other.id);
  assert.deepEqual(scene.pending[0]?.command.args, {
    edit: { _tag: "Place", groupId: group.id, targetId: other.id, side: "After" },
  });
});

test("an empty group can be populated from its row and pinned repositories stay visible", () => {
  const scene = startGrid({
    ...props,
    layout: { ...layout, groups: [group] },
  });

  scene.click(button("choose some")).childEmit(GroupDialog, group.id, { _tag: "Closed" });
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.click(button("Pin shop"));
  assert.deepEqual(scene.pending[0]?.command.args, {
    edit: { _tag: "Pin", key: repository.key, pinned: true },
  });
  scene.resolve(EditGrid, undefined);
  scene.props({ ...props, layout: { ...layout, pinned: [repository.key] } });
  assert.equal(scene.get(button("Pin shop")).attrs?.["aria-pressed"], "true");
  assert(scene.query(button(/^Pinned/)));
});

test("a focused pin follows its row across sections and falls back to the grid if collapsed", () => {
  const pin = button("Pin shop");
  const scene = startGrid(props);
  const pinned = { ...layout, pinned: [repository.key] };

  scene.focus(pin).props({ ...props, layout: pinned });
  assert.match(scene.pending[0]?.command.args, { ref: { key: /shop/ } });
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.blur(pin).props(props);
  assert.equal(scene.pending.length, 0);
  scene.fire(pin, "focus", { focusVisible: false }).props({ ...props, layout: pinned });
  assert.equal(scene.pending.length, 0);
  scene.props(props).fire(pin, "focus", { focusVisible: false }).keydown(pin, " ");
  scene.props({ ...props, layout: { ...pinned, collapsed: ["pinned"] } });
  assert.equal(scene.query(pin), undefined);
  assert.match(scene.pending[0]?.command.args, { ref: { key: /Repositories/ } });
});

const mountGrid = Effect.fnUntraced(function* (initial: Component.Props<typeof RepositoryGrid>) {
  const { service, requests, write } = yield* testLayoutDashboard(initial.layout);

  const play = yield* HtmlPlay.make(RepositoryGrid, initial).pipe(
    Effect.provide(
      Layer.mergeAll(
        CurrentSession.toLayer(() => Stream.never),
        LiveRuns.toLayer(() => Stream.never),
        Layer.mock(Hub, {}),
        CurrentLayout.layer.pipe(
          Layer.provideMerge(Layer.succeed(RepositoryLayoutService, service)),
        ),
      ).pipe(Layer.provideMerge(TestHost.layer())),
    ),
  );

  return { service, requests, write, play };
});

test(
  "the menu key on a repository's name opens its actions",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* mountGrid(props);

      yield* play.focus(shop);
      yield* play.press("ContextMenu");
      const menu = play.root.get(HtmlLocator.role("menu", { name: "Actions for shop" }));
      assert.equal(menu.attrs?.["data-open"], "");
    }),
  ),
);

test(
  "pin, drop and collapse save consecutive layout revisions through the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write, play } = yield* mountGrid(props);

      const save = Effect.fnUntraced(function* (revision: number) {
        const sent = yield* Queue.take(requests);
        assert.equal(sent.tag, "SetRepositoryLayout");
        const next = yield* service.current;
        assert.deepEqual(sent.payload, { layout: next, revision });
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: sent.id,
          exit: Exit.succeed({ revision: revision + 1 }),
        });
        yield* TestHost.settle;
        play.root.setProps({ ...props, layout: next });

        return next;
      });

      yield* play.click(button("Pin shop"));
      assert.deepEqual((yield* save(0)).pinned, [repository.key]);
      const held = { id: repository.key, from: place("pinned") };
      yield* play.mounted(TrackGridDrag, { _tag: "Started", ...held });
      yield* play.mounted(TrackGridDrag, {
        _tag: "Dropped",
        ...held,
        to: place("group:" + group.id),
      });
      const dropped = yield* save(1);
      assert.deepEqual(dropped.pinned, []);
      assert.deepEqual(dropped.groups, [{ ...group, repositories: [repository.key] }, other]);
      yield* play.click(work);
      assert.deepEqual((yield* save(2)).collapsed, ["group:" + group.id]);
      yield* play.expect(shop).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a repository dropped in another group keeps focus there, gets it back when the hub refuses, and leaves the next pin alone",
  testEffect(() =>
    Effect.gen(function* () {
      const second = {
        ...repository,
        key: RepositoryKey.make("github.com/acme/till"),
        label: "till",
      };

      const both = { ...props, fleet: { ...fleet, repositories: [repository, second] } };
      const { service, requests, write, play } = yield* mountGrid(both);

      const show = Effect.gen(function* () {
        yield* TestHost.settle;
        play.root.setProps({ ...both, layout: yield* service.current });
        yield* TestHost.settle;
      });

      const held = { id: repository.key, from: place("rest") };
      yield* play.mounted(TrackGridDrag, { _tag: "Started", ...held });
      yield* play.mounted(TrackGridDrag, {
        _tag: "Dropped",
        ...held,
        to: place("group:" + group.id),
      });
      const sent = yield* Queue.take(requests);
      yield* show;
      yield* play.expect(shop).toBeFocused();
      yield* play.focus(work);

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* show;
      assert.deepEqual((yield* service.current).groups, [group, other]);
      yield* play.expect(shop).toBeFocused();

      yield* play.focus(button("Pin till"));
      yield* play.click(button("Pin till"));
      yield* Queue.take(requests);
      yield* show;
      yield* play.expect(button("Pin till")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the delete dialog survives the optimistic removal of its section and shows an unconfirmed result",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write, play } = yield* mountGrid(props);
      yield* play.click(button("Actions for Work"));
      yield* play.click(button("Delete group…"));
      yield* play.click(button("Delete group"));
      const request = yield* Queue.take(requests);
      const pending = yield* service.current;
      assert.deepEqual(pending.groups, [other]);
      play.root.setProps({ ...props, layout: pending });
      yield* play.expect(HtmlLocator.role("dialog", { name: "Delete the Work group?" })).toExist();
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play.expect(Locator.text("may have applied")).toExist();
      play.root.setProps({ ...props, layout: yield* service.current });
      yield* play.click(button("Cancel"));
      yield* play.expect(button("Actions for Work")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("a missing checkout distinguishes first scan, absence, offline results and clone progress", () => {
  const missing = { ...fleet, repositories: [{ ...repository, checkouts: [] }] };
  const scene = startGrid({ ...props, fleet: missing });
  assert(scene.query(Locator.text("Not scanned")));
  const scanned = { ...machine, lastDiscoveryAt: machine.pairedAt };
  scene.props({ ...props, fleet: { ...missing, machines: [scanned] } });
  assert(scene.query(Locator.text("Not on this machine", { exact: true })));
  scene.props({
    ...props,
    fleet: {
      ...missing,
      machines: [{ ...scanned, connection: { _tag: "Offline", lastSeenAt: null } }],
    },
  });
  assert(scene.query(Locator.text("Not on this machine at the last scan")));
  scene.props({ ...props, fleet: { ...missing, machines: [scanned] } });

  const clone: ActionRun = {
    id: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
    batchId: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
    machineId: machine.id,
    machineName: "studio",
    repositoryKey: repository.key,
    repositoryName: repository.name,
    path: checkout.path,
    request: { _tag: "Clone", url: "https://github.com/acme/shop.git", destination: checkout.path },
    state: { _tag: "Running", startedAt: machine.pairedAt, progress: null },
  };

  scene.loaded("runs", { active: [clone], activeBatches: [], latest: [] });
  assert(scene.query(Locator.text("Cloning")));
  scene.loaded("runs", {
    active: [],
    activeBatches: [],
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
  });
  assert(scene.query(Locator.text("Clone failed")));
  scene.props(props).loaded("runs", {
    active: [{ ...clone, request: { _tag: "Fetch", path: checkout.path } }],
    activeBatches: [],
    latest: [],
  });
  assert(scene.query(Locator.text("Fetching")));
  assert.equal(scene.query(Locator.text("Clone failed")), undefined);
});

test("an empty grid offers to show hidden repositories after hiding the last row", () => {
  for (const base of [defaultRepositoryLayout, layout]) {
    const scene = startGrid({ ...props, layout: base });
    scene.props({ ...props, layout: { ...base, hidden: [repository.key] } });
    assert(scene.query(Locator.text("All repositories are hidden.")));
    scene.click(button("Show hidden repositories")).emitted({ _tag: "ResetFilters", hidden: true });
  }
});

test("a fleet without repositories is only waiting until its machines have been searched", () => {
  const empty = (machines: (typeof fleet)["machines"]) =>
    startGrid({ ...props, fleet: { ...fleet, machines, repositories: [] } });

  const heading = (name: string) => HtmlLocator.role("heading", { name });
  const searched = { ...machine, lastDiscoveryAt: machine.pairedAt };

  const unsearched = {
    ...searched,
    id: MachineId.make(crypto.randomUUID()),
    lastDiscoveryAt: null,
  };

  assert(empty([searched, unsearched]).query(heading("Waiting for the first scan")));

  const finished = empty([searched]);

  assert(finished.query(heading("No repositories found")));
  const folders = Locator.attr("href", `/fleet/${machine.id}?tab=settings`);
  assert(finished.query(folders));
  finished.props({
    ...props,
    fleet: { ...fleet, machines: [searched], repositories: [] },
    admin: false,
  });
  assert(finished.query(Locator.text("Ask an admin to choose other folders in Fleet.")));
  assert.equal(finished.query(folders), undefined);
});

test("an owner section counts affected repositories and retains the row selection", () => {
  const dirty = checkoutWith({
    ...mainGit,
    untracked: { items: ["new.ts"], total: 1 },
    head: {
      _tag: "Branch",
      name: "main",
      upstream: { name: "origin/main", ahead: 0, behind: 1, gone: false },
    },
  });

  const scene = startGrid({
    ...props,
    layout: { ...defaultRepositoryLayout, groupByOwner: true },
    selection: { repository: repository.key, machine: null },
    fleet: {
      ...fleet,
      repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout: dirty }] }],
    },
  });

  assert.equal(scene.get(shop).attrs?.["aria-current"], "true");
  assert.equal(scene.get(cell).attrs?.["aria-current"], undefined);
  assert(scene.query(Locator.attr("title", "1 with changes")));
  assert(scene.query(Locator.attr("title", "1 out of sync")));
  assert(scene.query(button(/acme/)));
});
test("a local repository with an unreadable checkout stays selectable in a flat grid", () => {
  const scene = startGrid({
    ...props,
    layout: defaultRepositoryLayout,
    fleet: {
      ...fleet,
      repositories: [
        {
          ...repository,
          identity: { _tag: "RootCommit", sha: "abcd" },
          checkouts: [
            {
              machineId: machine.id,
              checkout: { ...checkout, status: { _tag: "Failed", message: "Cannot open folder" } },
            },
          ],
        },
      ],
    },
  });

  assert(scene.query(Locator.text("Unreadable")));
  scene.click(shop).emitted({
    _tag: "Selected",
    selection: { repository: repository.key, machine: null },
  });
});

test(
  "a failed move from the row menu reports the result after the repository changes section",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write, play } = yield* mountGrid(props);
      yield* play.click(button("Actions for shop"));
      yield* play.click(button("Work"));
      const request = yield* Queue.take(requests);
      const pending = yield* service.current;
      assert.deepEqual(pending.groups[0]?.repositories, [repository.key]);
      play.root.setProps({ ...props, layout: pending });
      yield* TestHost.settle;
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* TestHost.settle;
      play.root.setProps({ ...props, layout: yield* service.current });
      yield* play.expect(Locator.text("may have applied")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a rescan that hides a row keeps the new group draft and the unconfirmed result",
  testEffect(() =>
    Effect.gen(function* () {
      const dirty = checkoutWith({ ...mainGit, untracked: { items: ["new.ts"], total: 1 } });

      const initial = {
        ...props,
        filter: "changes" as const,
        fleet: {
          ...fleet,
          repositories: [
            { ...repository, checkouts: [{ machineId: machine.id, checkout: dirty }] },
          ],
        },
      };

      const { service, requests, write, play } = yield* mountGrid(initial);
      yield* play.click(button("Actions for shop"));
      yield* play.click(button("New group…"));
      yield* play.expect(Locator.text("1 selected")).toExist();
      const name = HtmlLocator.role("textbox", { name: "Name" });
      yield* play.type(name, "Draft");
      yield* play.click(button("Create group"));
      const request = yield* Queue.take(requests);
      const pending = yield* service.current;
      assert.equal(pending.groups.length, 3);
      play.root.setProps({ ...initial, fleet, layout: pending });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("No repositories match.")).toExist();
      assert.equal((yield* service.current).groups.length, 3);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* TestHost.settle;
      assert.deepEqual(yield* service.current, layout);
      play.root.setProps({ ...initial, fleet, layout: yield* service.current });
      yield* play.expect(Locator.text("may have applied")).toExist();
      assert.equal(HtmlLocator.value(play.root.get(name)), "Draft");
      yield* play.click(button("Cancel"));
      yield* play.expect(Locator.text("No repositories match.")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saving the first member returns focus to the group once choose some disappears",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write, play } = yield* mountGrid(props);
      yield* play.click(
        Locator.inside(Locator.attr("id", "group:" + group.id), button("choose some")),
      );
      yield* play.click(HtmlLocator.role("checkbox", { name: /shop/ }));
      yield* play.click(button("Save"));
      const request = yield* Queue.take(requests);
      const pending = yield* service.current;
      assert.deepEqual(pending.groups[0]?.repositories, [repository.key]);
      play.root.setProps({ ...props, layout: pending });
      yield* TestHost.settle;
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.succeed({ revision: 1 }),
      });
      yield* play.expect(work).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
test(
  "a filtered group editor survives removal of its last matching member during a save",
  testEffect(() =>
    Effect.gen(function* () {
      const initial = {
        ...props,
        query: "shop",
        layout: { ...layout, groups: [{ ...group, repositories: [repository.key] }, other] },
      };

      const { service, requests, write, play } = yield* mountGrid(initial);
      yield* play.click(button("Actions for Work"));
      yield* play.click(button("Edit group…"));
      yield* play.expect(HtmlLocator.role("dialog", { name: "Edit Work" })).toExist();
      assert.equal(
        HtmlLocator.value(play.root.get(HtmlLocator.role("textbox", { name: "Name" }))),
        "Work",
      );
      const member = HtmlLocator.role("checkbox", { name: /shop/ });
      yield* play.click(member);
      yield* play.click(button("Save"));
      const request = yield* Queue.take(requests);
      const pending = yield* service.current;
      assert.deepEqual(pending.groups[0]?.repositories, []);
      play.root.setProps({ ...initial, layout: pending });
      yield* TestHost.settle;
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* TestHost.settle;
      play.root.setProps({ ...initial, layout: yield* service.current });
      yield* play.expect(Locator.text("may have applied")).toExist();
      assert.equal(HtmlLocator.checked(play.root.get(member)), false);
      yield* play.click(button("Cancel"));
      yield* play.expect(button("Actions for Work")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "collapsing the empty group in another tab returns focus to the heading on cancel",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* mountGrid(props);
      yield* play.click(
        Locator.inside(Locator.attr("id", "group:" + group.id), button("choose some")),
      );
      play.root.setProps({ ...props, layout: { ...layout, collapsed: ["group:" + group.id] } });
      yield* play.click(button("Cancel"));
      assert.equal(play.root.get(work).attrs?.["aria-expanded"], "false");
      yield* play.expect(work).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a clone draft stays open when another tab moves the repository into a collapsed group",
  testEffect(() =>
    Effect.gen(function* () {
      const mini = {
        ...machine,
        id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
        customName: "mini",
      };

      const initial = { ...props, fleet: { ...fleet, machines: [machine, mini] } };
      const { play } = yield* mountGrid(initial);
      yield* play.click(button("Actions for shop"));
      yield* play.click(button("Clone to another machine"));
      yield* play.click(HtmlLocator.role("checkbox", { name: "mini" }));
      const folder = HtmlLocator.role("textbox", { name: /New folder/ });
      yield* play.type(folder, "copy");
      play.root.setProps({
        ...initial,
        layout: {
          ...layout,
          groups: [{ ...group, repositories: [repository.key] }],
          collapsed: ["group:" + group.id],
        },
      });
      yield* TestHost.settle;
      yield* play.expect(shop).toBeAbsent();
      assert.equal(HtmlLocator.value(play.root.get(folder)), "copy");
      play.root.setProps({ ...initial, fleet: { ...initial.fleet, repositories: [] } });
      yield* play.expect(button("Clone")).toBeAbsent();
      yield* play.expect(HtmlLocator.role("dialog")).toExist();
      play.root.setProps(initial);
      yield* play.expect(folder).toExist();
      assert.equal(HtmlLocator.value(play.root.get(folder)), "copy");
      yield* play.click(button("Cancel"));
      yield* play.expect(button("Actions for shop")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
