import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlScene, HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed, LiveRuns } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { admin } from "#/rpc/testDashboard.ts";
import { BatchId, RunId, type ActionRun } from "@fleetfrog/protocol/domain/activity";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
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
  mainGit,
  fleet,
  machine,
  repository,
} from "../actions/testActionTargets.ts";
import { EditGrid } from "./gridLayout.ts";
import { dragType } from "./gridMessages.ts";
import { GroupDialog } from "./GroupDialog.ts";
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
const props = { fleet, layout, live: true, selection: null, filter: "all" as const, query: "" };
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const shop = button("shop");
const work = button(/^Work/);

const cell = Locator.attr("data-cell", "0:1");
const selection = { repository: repository.key, machine: machine.id };

test("clicking selects a checkout and arrow keys change the current selection without adding history", () => {
  const scene = HtmlScene.start(RepositoryGrid, props).keepPending("runs");
  scene.click(cell).emitted({ _tag: "Selected", selection, history: "push" });
  scene.props({ ...props, selection });
  assert.equal(scene.pending.length, 0);
  assert.equal(scene.get(cell).attrs?.["aria-current"], "true");
  scene
    .keydown(cell, "ArrowLeft")
    .expectDefaultPrevented()
    .emitted({ _tag: "Selected", selection: { ...selection, machine: null }, history: "replace" });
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

  const scene = HtmlScene.start(RepositoryGrid, {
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
  }).keepPending("runs");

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

test("search reveals a collapsed group, disables collapse and distinguishes no matches", () => {
  const grouped = {
    ...layout,
    groups: [{ ...group, repositories: [repository.key] }],
    collapsed: ["group:" + group.id],
  };

  const scene = HtmlScene.start(RepositoryGrid, { ...props, layout: grouped }).keepPending("runs");
  assert.equal(scene.query(shop), undefined);
  scene.click(work);
  assert.deepEqual(scene.pending[0]?.command.args, {
    edit: { _tag: "Collapse", id: "group:" + group.id, collapsed: false },
  });
  scene.fail(EditGrid, new HubRequestFailed({ message: "Check your connection" }));
  assert(scene.query(Locator.text("Check your connection")));
  scene.props({ ...props, layout: grouped, query: "SHOP" });
  scene.expect(work).toBeDisabled();
  assert(scene.query(shop));
  scene.props({ ...props, layout: grouped, query: "nothing" });
  assert(scene.query(Locator.text("No repositories match.")));
});

test("a repository drop creates a pin destination and moves into a group, while a group drop reorders it", () => {
  const scene = HtmlScene.start(RepositoryGrid, props).keepPending("runs");
  scene.fire(Locator.and(Locator.attr("draggable", "true"), Locator.tag("div")), "dragstart", {});
  assert(scene.query(button(/^Pinned/)));
  const target = Locator.attr("id", "group:" + group.id);
  scene.fire(target, "dragenter", {}).fire(target, "dragleave", {});
  scene.drop(Locator.attr("id", "group:" + group.id), { data: { [dragType]: repository.key } });
  assert.match(scene.pending[0]?.command.args, {
    edit: { _tag: "Drop", id: "group:" + group.id, repository: { key: repository.key } },
  });
  scene.resolve(EditGrid, undefined);
  assert.equal(scene.query(button(/^Pinned/)), undefined);
  scene
    .fire(work, "dragstart", {})
    .drop(Locator.attr("id", "group:" + other.id), { data: { [dragType]: group.id } });
  assert.deepEqual(scene.pending[0]?.command.args, {
    edit: { _tag: "Place", groupId: group.id, targetId: other.id, side: "After" },
  });
  scene.resolve(EditGrid, undefined);
  scene.fire(work, "dragstart", {}).fire(work, "dragend", {});
  assert.equal(scene.pending.length, 0);
});

test("an empty group can be populated from its row and pinned repositories stay visible", () => {
  const scene = HtmlScene.start(RepositoryGrid, {
    ...props,
    layout: { ...layout, groups: [group] },
  }).keepPending("runs");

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
  const scene = HtmlScene.start(RepositoryGrid, props).keepPending("runs");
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
      yield* play.fire(shop, "dragstart");
      yield* play.drop(work, { data: { [dragType]: repository.key } });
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
  const scene = HtmlScene.start(RepositoryGrid, { ...props, fleet: missing }).keepPending("runs");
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

  const scene = HtmlScene.start(RepositoryGrid, {
    ...props,
    layout: { ...defaultRepositoryLayout, groupByOwner: true },
    selection: { repository: repository.key, machine: null },
    fleet: {
      ...fleet,
      repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout: dirty }] }],
    },
  }).keepPending("runs");

  assert.equal(scene.get(shop).attrs?.["aria-current"], "true");
  assert.equal(scene.get(cell).attrs?.["aria-current"], undefined);
  assert(scene.query(Locator.attr("title", "1 with changes")));
  assert(scene.query(Locator.attr("title", "1 out of sync")));
  assert(scene.query(button(/acme/)));
});
test("a local repository with an unreadable checkout stays selectable in a flat grid", () => {
  const scene = HtmlScene.start(RepositoryGrid, {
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
  }).keepPending("runs");

  assert(scene.query(Locator.text("Unreadable")));
  scene.click(shop).emitted({
    _tag: "Selected",
    history: "push",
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

test("activity opens the latest session even after its checkout was removed", () => {
  const laptop = { ...machine, id: MachineId.make(crypto.randomUUID()) };
  const session = SessionId.make(crypto.randomUUID());

  const scene = HtmlScene.start(RepositoryGrid, {
    ...props,
    fleet: { ...fleet, machines: [machine, laptop] },
    history: { owner: admin.id, mode: "activity" },
  })
    .keepPending("runs")
    .loaded("history", {
      _tag: "Activity",
      cells: [
        {
          repository: repository.key,
          machine: laptop.id,
          session,
          title: "Fix notifications",
          tool: "codex",
          activeAt: "2026-06-03T10:00:00Z",
        },
      ],
    });

  assert(scene.query(Locator.text("No sessions")));
  assert.equal(
    scene.get(HtmlLocator.role("link", { name: /Fix notifications/ })).attrs?.href,
    `/sessions/${session}`,
  );
  scene.props({
    ...props,
    fleet: { ...fleet, machines: [machine, laptop] },
    history: { owner: admin.id, mode: "usage" },
  });
  assert.equal(scene.query(HtmlLocator.role("link", { name: /Fix notifications/ })), undefined);
});

test("usage sorts by the row total, including sessions on other machines", () => {
  const docs = {
    ...repository,
    key: RepositoryKey.make("remote:github.com/acme/docs"),
    label: "docs",
  };

  const laptop = { ...machine, id: MachineId.make(crypto.randomUUID()) };

  const scene = HtmlScene.start(RepositoryGrid, {
    ...props,
    fleet: { ...fleet, repositories: [repository, docs], machines: [machine, laptop] },
    history: { owner: admin.id, mode: "usage" },
  })
    .keepPending("runs")
    .loaded("history", {
      _tag: "Usage",
      cells: [
        {
          repository: repository.key,
          machine: machine.id,
          cost: 6,
          sessions: 3,
          unpriced: 0,
          counting: false,
        },
        {
          repository: docs.key,
          machine: machine.id,
          cost: 4,
          sessions: 1,
          unpriced: 0,
          counting: false,
        },
        {
          repository: docs.key,
          machine: laptop.id,
          cost: 3,
          sessions: 2,
          unpriced: 0,
          counting: false,
        },
        {
          repository: repository.key,
          machine: MachineId.make(crypto.randomUUID()),
          cost: 40,
          sessions: 1,
          unpriced: 0,
          counting: false,
        },
      ],
    });

  assert.equal(scene.get(button(/^docs/)).attrs?.["data-cell"], "0:0");
  assert(scene.query(Locator.text("$7.00")));
  assert(scene.query(Locator.text("2 sessions")));
  assert(scene.query(Locator.text("1 session")));
});

test("pending imports affect only their own machine and repository total", () => {
  const docs = { ...repository, key: RepositoryKey.make("root:docs"), label: "docs" };
  const laptop = { ...machine, id: MachineId.make(crypto.randomUUID()) };

  const scene = HtmlScene.start(RepositoryGrid, {
    ...props,
    fleet: { ...fleet, repositories: [repository, docs], machines: [machine, laptop] },
    history: { owner: admin.id, mode: "usage" },
  })
    .keepPending("runs")
    .loaded("history", {
      _tag: "Usage",
      cells: [
        {
          repository: repository.key,
          machine: laptop.id,
          sessions: 0,
          cost: null,
          unpriced: 0,
          counting: true,
        },
      ],
    });

  assert.equal(scene.all(Locator.text("No usage")).length, 2);
  assert(scene.query(Locator.text("Counting…")));
  assert(scene.query(Locator.text("$0.00")));
  assert(scene.query(Locator.text("Still counting")));
});
