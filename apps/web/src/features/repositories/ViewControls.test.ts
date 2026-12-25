import { Effect, Layer, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, isMatch, test } from "ubqtest";

import { HubRequestFailed, WriteRejected } from "#/rpc/Hub.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import { defaultRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { repository } from "../actions/testActionTargets.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";
import { ViewControls } from "./ViewControls.ts";

import type { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

const layout = defaultRepositoryLayout;
const props = { repositories: [repository], layout };

const sortTrigger = HtmlLocator.role("button", { name: "Sort: Name" });
const groupsTrigger = HtmlLocator.role("button", { name: "Groups" });
const nameRadio = HtmlLocator.role("radio", { name: /^Name/ });
const updatedRadio = HtmlLocator.role("radio", { name: /^Recently updated/ });
const attentionRadio = HtmlLocator.role("radio", { name: /^Needs attention/ });
const groupByOwner = HtmlLocator.role("switch", { name: "Group by owner" });
const newGroup = HtmlLocator.role("button", { name: "New group…" });
const dialog = HtmlLocator.role("dialog", { name: "New group" });

function testLayer(changes: RepositoryLayout[], failure: () => string | null = () => null) {
  let current = layout;

  return Layer.mergeAll(
    CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
    Layer.mock(RepositoryLayoutService, {
      change: (update) =>
        Effect.gen(function* () {
          const updated = update(current);

          if (updated instanceof WriteRejected) {
            return yield* updated;
          }

          const error = failure();

          if (error !== null) {
            return yield* new HubRequestFailed({ message: error });
          }

          current = updated;
          changes.push(updated);

          return undefined;
        }),
    }),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

test(
  "the view controls keep focus on their triggers, expose sort and grouping controls and close a menu on Escape",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(sortTrigger);
      yield* play.expect(nameRadio).toExist();
      yield* play.expect(Locator.text("Sort by")).toExist();
      yield* play.expect(Locator.text("Recently updated")).toExist();
      yield* play.expect(Locator.text("Newest commit on any machine first")).toExist();
      yield* play.expect(Locator.text("Needs attention")).toExist();
      yield* play.expect(Locator.text("Problems, then changes, then out of sync")).toExist();
      yield* play.expect(sortTrigger).toBeFocused();
      assert.equal(HtmlLocator.checked(play.root.get(nameRadio)), true);
      assert.equal(HtmlLocator.checked(play.root.get(updatedRadio)), false);

      const { host } = yield* TestHost.TestHost;

      const sortMenu = host
        .mounts()
        .find(({ mount }) => isMatch(mount.args, { open: true, initialFocus: false }));

      assert(sortMenu);
      sortMenu.answer({ _tag: "PressedEscape" });
      yield* TestHost.settle;
      yield* play.expect(nameRadio).toBeAbsent();
      yield* play.expect(sortTrigger).toBeFocused();

      yield* play.click(groupsTrigger);
      yield* play.expect(newGroup).toExist();
      yield* play.expect(groupByOwner).toExist();
      const describedBy = play.root.get(groupByOwner).attrs?.["aria-describedby"];
      assert(describedBy);
      assert.equal(
        Locator.textOf(play.root.get(Locator.attr("id", describedBy))),
        "A section for each user or organisation, after your own groups",
      );
      yield* play.expect(groupsTrigger).toBeFocused();

      const groupsMenu = host
        .mounts()
        .find(({ mount }) => isMatch(mount.args, { open: true, initialFocus: false }));

      assert(groupsMenu);
      groupsMenu.answer({ _tag: "PressedEscape" });
      yield* TestHost.settle;
      yield* play.expect(groupByOwner).toBeAbsent();
      yield* play.expect(groupsTrigger).toBeFocused();
    }).pipe(Effect.provide(testLayer([]))),
  ),
);

test(
  "choosing a sort order closes the menu and updates the layout",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(sortTrigger);
      yield* play.click(updatedRadio);
      yield* play.expect(updatedRadio).toBeAbsent();
      assert.deepEqual(changes, [{ ...layout, sort: "updated" }]);

      play.root.setProps({
        repositories: [repository],
        layout: { ...layout, sort: "updated" },
      });
      yield* play.click(HtmlLocator.role("button", { name: "Sort: Recently updated" }));
      assert.equal(HtmlLocator.checked(play.root.get(updatedRadio)), true);
    }).pipe(Effect.provide(testLayer(changes)));
  }),
);

test(
  "grouping by owner updates the layout and keeps the menu open",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(groupsTrigger);
      yield* play.click(groupByOwner);
      assert.deepEqual(changes, [{ ...layout, groupByOwner: true }]);
      yield* play.expect(groupByOwner).toExist();

      play.root.setProps({
        repositories: [repository],
        layout: { ...layout, groupByOwner: true },
      });
      yield* TestHost.settle;
      assert.equal(HtmlLocator.checked(play.root.get(groupByOwner)), true);

      yield* play.click(groupByOwner);
      assert.deepEqual(changes, [
        { ...layout, groupByOwner: true },
        { ...layout, groupByOwner: false },
      ]);
    }).pipe(Effect.provide(testLayer(changes)));
  }),
);

test(
  "a failed layout change shows the supplied error and clears it on the next change",
  testEffect(() => {
    const errors = ["Check your connection", "You switched accounts before this change was saved."];

    const changes: RepositoryLayout[] = [];
    let attempt = 0;

    return Effect.gen(function* () {
      const play = yield* playWithToasts((h) => ViewControls(h, { props }));

      yield* play.click(sortTrigger);
      yield* play.click(attentionRadio);
      yield* play.expect(attentionRadio).toBeAbsent();
      yield* play.expect(Locator.text("Check your connection")).toExist();

      yield* play.click(groupsTrigger);
      yield* play.click(groupByOwner);
      yield* play
        .expect(Locator.text("You switched accounts before this change was saved."))
        .toExist();
      assert.equal(play.root.query(Locator.text("Check your connection")), undefined);
      assert.deepEqual(changes, []);
    }).pipe(
      Effect.provide(
        testLayer(changes, () => {
          const error = errors[attempt];
          attempt += 1;

          return error ?? null;
        }),
      ),
    );
  }),
);

test(
  "creating a group from the menu saves it and returns focus to the groups trigger",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(groupsTrigger);
      yield* play.click(newGroup);
      yield* play.expect(dialog).toExist();
      yield* play.expect(groupByOwner).toBeAbsent();
      yield* play.type(HtmlLocator.role("textbox", { name: "Name" }), " Work ");
      yield* play.click(HtmlLocator.role("checkbox", { name: /shop/ }));
      yield* play.click(HtmlLocator.role("button", { name: "Create group" }));
      yield* play.expect(dialog).toBeAbsent();

      assert.equal(changes.length, 1);
      const [updated] = changes;
      assert(updated);
      assert.equal(updated.groups.length, 1);
      const [created] = updated.groups;
      assert(created);
      assert.equal(created.name, "Work");
      assert.deepEqual(created.repositories, [repository.key]);
      yield* play.expect(groupsTrigger).toBeFocused();
    }).pipe(Effect.provide(testLayer(changes)));
  }),
);

test(
  "Escape closes the new group dialog and returns focus to the groups trigger",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ViewControls, props);

      yield* play.click(groupsTrigger);
      yield* play.click(newGroup);
      yield* play.expect(dialog).toExist();

      const { host } = yield* TestHost.TestHost;

      const groupDialog = host
        .mounts()
        .find(({ mount }) => isMatch(mount.args, { open: true, initialFocus: true }));

      assert(groupDialog);
      groupDialog.answer({ _tag: "PressedEscape" });
      yield* TestHost.settle;
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(groupsTrigger).toBeFocused();
    }).pipe(Effect.provide(testLayer([]))),
  ),
);
