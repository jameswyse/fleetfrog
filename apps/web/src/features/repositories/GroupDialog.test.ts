import { Effect, Layer, Stream } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { repository } from "../actions/testActionTargets.ts";
import { CurrentLayout, RepositoryLayoutService } from "../projects/RepositoryLayoutService.ts";
import { GroupDialog } from "./GroupDialog.ts";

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

test("the group editor rejects blank or duplicate names and focuses the invalid field", () => {
  const scene = HtmlScene.start(GroupDialog, props).loaded("layout", layout);

  for (const value of ["   ", " tools "]) {
    scene.type(name, value).click(create);
    assert.equal(scene.get(name).attrs?.["aria-invalid"], "true");
    assert.match(scene.pending[0]?.command.args, { ref: { key: "Group name" } });
    scene.resolve(HtmlCommand.Focus, { found: true });
  }
});

test("filtering the group list preserves pinned choices and identifies a move from another group", () => {
  const scene = HtmlScene.start(GroupDialog, props).loaded("layout", layout);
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
              Effect.suspend(() => {
                changes.push(update(layout));

                return changes.length === 1 ? Effect.fail("Check your connection") : Effect.void;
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
                changes.push(update(current));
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
              Effect.suspend(() => {
                changes.push(update(changes.at(-1) ?? layout));

                return changes.length === 1 ? Effect.fail("Check the result") : Effect.void;
              }),
          }),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
    );
  }),
);

test(
  "saving after a concurrent deletion leaves the moved repository in its new group",
  testEffect(() => {
    const moved = { ...other, id: props.id, name: "Work" };
    const latest = { ...layout, groups: [moved] };
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(GroupDialog, {
        ...props,
        id: other.id,
        name: other.name,
        initialMembers: other.repositories,
      });

      yield* play.type(name, "Team");
      yield* play.click(HtmlLocator.role("button", { name: "Save" }));
      assert.deepEqual(changes.at(-1), latest);
      assert.deepEqual(play.root.emitted, []);
      yield* play.expect(Locator.text("no longer exists")).toExist();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
          Layer.mock(RepositoryLayoutService, {
            current: Effect.succeed(latest),
            change: (update) =>
              Effect.sync(() => {
                changes.push(update(latest));
              }),
          }),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
    );
  }),
);
