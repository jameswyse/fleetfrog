import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed, WriteRejected } from "#/rpc/Hub.ts";
import { RepositoryLayoutChanged } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { repository } from "../actions/testActionTargets.ts";
import { GroupDialog } from "./GroupDialog.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";
import { testLayoutDashboard } from "./testLayoutDashboard.ts";
import { ViewControls } from "./ViewControls.ts";

import type { Component } from "effect/ui";

const other = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000001"),
  name: "Tools",
  repositories: [repository.key],
};

const layout = { ...defaultRepositoryLayout, groups: [other], pinned: [repository.key] };

const props = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000002"),
  name: null,
  repositories: [repository],
  initialMembers: [],
};

const name = HtmlLocator.role("textbox", { name: "Name" });
const create = HtmlLocator.role("button", { name: "Create group" });

function editor(repositories = [repository]) {
  return HtmlScene.start(ViewControls, {
    opening: props,
    layout,
    repositories,
    machines: [],
    archived: 0,
    columns: defaultGridColumns,
  });
}

test("the group editor rejects blank or duplicate names and focuses the invalid field", () => {
  const scene = editor();

  for (const value of ["   ", " tools "]) {
    scene.type(name, value).click(create);
    assert.equal(scene.get(name).attrs?.["aria-invalid"], "true");
    assert.match(scene.pending[0]?.command.args, { ref: { key: "Group name" } });
    scene.resolve(HtmlCommand.Focus, { found: true });
  }
});

test("the edit shortcut keeps the original group selected when its new name is taken", () => {
  const work = { id: props.id, name: "Work", repositories: [] };

  const scene = HtmlScene.start(ViewControls, {
    opening: { ...props, name: work.name },
    layout: { ...layout, groups: [work, other] },
    repositories: [repository],
    machines: [],
    archived: 0,
    columns: defaultGridColumns,
  });

  scene.type(name, "Tools").click(HtmlLocator.role("button", { name: "Save" }));
  scene.resolve(HtmlCommand.Focus, { found: true });
  scene.type(name, "Client").click(HtmlLocator.role("button", { name: "Save" }));
  assert.match(scene.pending[0]?.command.args, {
    edit: { groups: { next: [{ id: work.id, name: "Client" }, other] } },
  });
});

test("unchecking a preselected repo in the shortcut leaves it in its original group", () => {
  const scene = HtmlScene.start(ViewControls, {
    opening: { ...props, initialMembers: [repository.key] },
    layout,
    repositories: [repository],
    machines: [],
    archived: 0,
    columns: defaultGridColumns,
  });

  scene.type(name, "Client").click(HtmlLocator.role("checkbox", { name: /shop/ }));
  assert(scene.query(Locator.text("In Tools")));
  scene.click(create);
  assert.match(scene.pending[0]?.command.args, {
    edit: { groups: { next: [other, { id: props.id, name: "Client", repositories: [] }] } },
  });
});

test("filtering the group list preserves pinned choices and identifies a move from another group", () => {
  const others = ["api", "docs", "lamp", "legacy", "pond", "pump", "seed", "vine"].map((label) => ({
    ...repository,
    key: RepositoryKey.make(`remote:github.com/acme/${label}`),
    label,
    identity: { _tag: "Remote" as const, host: "github.com", path: `acme/${label}` },
  }));

  const scene = editor([repository, ...others]);

  const item = HtmlLocator.role("checkbox", { name: /shop/ });
  const filter = HtmlLocator.role("searchbox");
  assert(scene.query(Locator.text("In Tools")));
  scene.click(item).type(filter, "missing");
  assert.equal(scene.query(item), undefined);
  assert(scene.query(Locator.text("1 selected")));
  assert(scene.query(Locator.text("stay in Pinned")));
  scene.type(filter, "ACME");
  assert.equal(HtmlLocator.checked(scene.get(item)), true);
});

test("a group being saved can't be closed until the hub answers", () => {
  const scene = editor();
  const close = HtmlLocator.role("button", { name: "Close" });
  assert(scene.query(close));
  scene.type(name, "Work").click(create);
  assert.equal(scene.query(close), undefined);
  assert.equal(scene.get(HtmlLocator.role("button", { name: "Cancel" })).attrs?.disabled, "");
});

test(
  "the editor moves the chosen repository, preserves pins and closes only after saving",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(GroupDialog, props);
      yield* play.type(name, " Work ");
      yield* play.click(HtmlLocator.role("checkbox", { name: /shop/ }));
      yield* play.click(create);
      yield* play.expect(Locator.text("Check your connection")).toExist();
      assert.deepEqual(play.root.emitted, []);
      yield* play.click(create);
      assert.deepEqual(changes.at(-1), {
        ...layout,
        groups: [
          { ...other, repositories: [] },
          { id: props.id, name: "Work", repositories: [repository.key] },
        ],
      });
      assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
          Layer.mock(RepositoryLayoutService, {
            change: (update) =>
              Effect.gen(function* () {
                const updated = update(layout);

                if (updated instanceof WriteRejected) {
                  return yield* updated;
                }

                changes.push(updated);

                if (changes.length === 1) {
                  return yield* new HubRequestFailed({ message: "Check your connection" });
                }

                return undefined;
              }),
          }),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
    );
  }),
);

test(
  "editing a group removes only the unchecked member after a concurrent addition",
  testEffect(() => {
    const added = RepositoryKey.make("remote:github.com/acme/docs");

    const opening = {
      ...props,
      id: other.id,
      name: other.name,
      initialMembers: other.repositories,
    };

    const fresh = { ...other, repositories: [repository.key, added] };
    const current = { ...layout, groups: [fresh] };
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(GroupDialog, opening);
      yield* play.expect(HtmlLocator.role("dialog", { name: "Edit Tools" })).toExist();
      yield* play.click(HtmlLocator.role("checkbox", { name: /shop/ }));
      play.root.setProps({ ...opening, initialMembers: fresh.repositories });
      yield* play.type(name, "Team");
      yield* play.click(HtmlLocator.role("button", { name: "Save" }));
      assert.deepEqual(changes.at(-1)?.groups, [
        { id: other.id, name: "Team", repositories: [added] },
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          CurrentLayout.toLayer(() => Stream.make(current).pipe(Stream.concat(Stream.never))),
          Layer.mock(RepositoryLayoutService, {
            current: Effect.succeed(current),
            change: (update) =>
              Effect.sync(() => {
                const updated = update(current);
                assert(!(updated instanceof WriteRejected));
                changes.push(updated);
              }),
          }),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
    );
  }),
);

test(
  "a changed retry removes an earlier choice even if the hub applied the unconfirmed create",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(GroupDialog, props);
      const shop = HtmlLocator.role("checkbox", { name: /shop/ });
      yield* play.type(name, "Work");
      yield* play.click(shop);
      yield* play.click(create);
      yield* play.expect(Locator.text("Check the result")).toExist();
      yield* play.click(shop);
      yield* play.click(create);
      assert.deepEqual(changes.at(-1)?.groups.at(-1)?.repositories, []);
      assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
          Layer.mock(RepositoryLayoutService, {
            change: (update) =>
              Effect.gen(function* () {
                const updated = update(changes.at(-1) ?? layout);

                if (updated instanceof WriteRejected) {
                  return yield* updated;
                }

                changes.push(updated);

                if (changes.length === 1) {
                  return yield* new HubRequestFailed({ message: "Check the result" });
                }

                return undefined;
              }),
          }),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
    );
  }),
);

const connectedEditor = Effect.fn("connectedEditor")(function* (
  opening: Component.Props<typeof GroupDialog>,
  initial: RepositoryLayout = defaultRepositoryLayout,
) {
  const { service, requests, write } = yield* testLayoutDashboard(initial);

  const play = yield* HtmlPlay.make(GroupDialog, opening).pipe(
    Effect.provide(
      CurrentLayout.layer.pipe(Layer.provideMerge(Layer.succeed(RepositoryLayoutService, service))),
    ),
  );

  const conflict = Effect.fn("conflict")(function* (latest: RepositoryLayout) {
    const request = yield* Queue.take(requests);
    yield* write({
      _tag: "Exit",
      clientId: 0,
      requestId: request.id,
      exit: Exit.fail(new RepositoryLayoutChanged({ current: { layout: latest, revision: 1 } })),
    });
  });

  return { play, service, requests, conflict, write };
});

test(
  "a group name taken in another tab during save keeps the editor open without a duplicate write",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, service, requests, conflict } = yield* connectedEditor(props);
      yield* play.type(name, "tools");
      yield* play.click(create);
      const shop = HtmlLocator.role("checkbox", { name: /shop/ });
      yield* play.expect(name).toBeDisabled();
      yield* play.expect(shop).toBeDisabled();
      yield* conflict(layout);
      yield* play.expect(Locator.text("already have a group")).toExist();
      yield* play.expect(name).toBeDisabled(false);
      yield* play.expect(shop).toBeDisabled(false);
      assert.equal(play.root.get(name).attrs?.["aria-invalid"], "true");
      assert.deepEqual(play.root.emitted, []);
      assert.deepEqual(yield* service.current, layout);
      assert.equal(yield* Queue.size(requests), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saving after a concurrent deletion leaves the moved repository in its new group",
  testEffect(() =>
    Effect.gen(function* () {
      const moved = { ...other, id: props.id, name: "Work" };
      const latest = { ...layout, groups: [moved] };

      const { play, service, requests, conflict } = yield* connectedEditor(
        {
          ...props,
          id: other.id,
          name: other.name,
          initialMembers: other.repositories,
        },
        layout,
      );

      yield* play.type(name, "Team");
      yield* play.click(HtmlLocator.role("button", { name: "Save" }));
      yield* conflict(latest);
      yield* play.expect(Locator.text("no longer exists")).toExist();
      assert.deepEqual(play.root.emitted, []);
      assert.deepEqual(yield* service.current, latest);
      assert.equal(yield* Queue.size(requests), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a corrected save after an unconfirmed move restores membership on a revision conflict",
  testEffect(() =>
    Effect.gen(function* () {
      const work = { id: props.id, name: "Work", repositories: [] };
      const initial = { ...layout, groups: [other, work] };

      const { play, requests, write, conflict, service } = yield* connectedEditor(
        { ...props, name: work.name },
        initial,
      );

      const shop = HtmlLocator.role("checkbox", { name: /shop/ });
      const save = HtmlLocator.role("button", { name: "Save" });
      yield* play.click(shop);
      yield* play.click(save);
      const request = yield* Queue.take(requests);
      const accepted = yield* service.current;
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play.expect(Locator.text("may have applied")).toExist();
      yield* play.click(shop);
      yield* play.click(save);
      assert.deepEqual(play.root.emitted, []);
      yield* conflict({ ...accepted, sort: "updated" });
      const retry = yield* Queue.take(requests);
      const expected: RepositoryLayout = { ...initial, sort: "updated" };
      assert.deepEqual(retry.payload, { layout: expected, revision: 1 });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: retry.id,
        exit: Exit.succeed({ revision: 2 }),
      });
      yield* TestHost.settle;
      assert.deepEqual(yield* service.current, expected);
      assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the group name and membership unlock after an unconfirmed save",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, requests, write } = yield* connectedEditor(props);
      const shop = HtmlLocator.role("checkbox", { name: /shop/ });
      yield* play.type(name, "Work");
      yield* play.click(shop);
      yield* play.click(create);
      const request = yield* Queue.take(requests);
      yield* play.expect(name).toBeDisabled();
      yield* play.expect(shop).toBeDisabled();
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play.expect(Locator.text("may have applied")).toExist();
      yield* play.expect(name).toBeDisabled(false);
      yield* play.expect(shop).toBeDisabled(false);
      yield* play.expect(name).toBeFocused();
      assert.equal(HtmlLocator.value(play.root.get(name)), "Work");
      assert.equal(HtmlLocator.checked(play.root.get(shop)), true);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
