import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { HubRequestFailed, WriteRejected } from "#/rpc/Hub.ts";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { repository } from "../actions/testActionTargets.ts";
import { DeleteGroupDialog } from "./DeleteGroupDialog.ts";
import { RepositoryLayoutService } from "./RepositoryLayoutService.ts";

const otherGroup = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000001"),
  name: "Other",
  repositories: [],
};

const group = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000002"),
  name: "Tools",
  repositories: [repository.key],
};

const layout = { ...defaultRepositoryLayout, groups: [otherGroup, group] };

test("the delete dialog describes where repositories go and closes on cancel", () => {
  const scene = HtmlScene.start(DeleteGroupDialog, { group, layout });

  assert(scene.query(HtmlLocator.role("dialog", { name: "Delete the Tools group?" })));
  assert(
    scene.query(
      Locator.text("Its 1 repository move to Ungrouped. Nothing changes on your machines."),
    ),
  );
  scene.click(HtmlLocator.role("button", { name: "Cancel" })).emitted({ _tag: "Closed" });
});

test("the delete dialog covers empty groups and owner sections", () => {
  const empty = HtmlScene.start(DeleteGroupDialog, {
    group: { ...group, repositories: [] },
    layout: defaultRepositoryLayout,
  });

  assert(empty.query(Locator.text("The group is empty, so nothing else changes.")));

  const owned = HtmlScene.start(DeleteGroupDialog, {
    group,
    layout: { ...defaultRepositoryLayout, groupByOwner: true },
  });

  assert(
    owned.query(
      Locator.text(
        "Its 1 repository move to their owners' sections. Nothing changes on your machines.",
      ),
    ),
  );
});

test(
  "a failed delete stays open with the supplied error and closes after a retry",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];
    let attempts = 0;

    return Effect.gen(function* () {
      const services = Layer.mock(RepositoryLayoutService, {
        change: (update) =>
          Effect.gen(function* () {
            if (attempts === 0) {
              attempts += 1;

              return yield* new HubRequestFailed({ message: "Check your connection" });
            }

            const updated = update(layout);

            if (updated instanceof WriteRejected) {
              return yield* updated;
            }

            changes.push(updated);

            return undefined;
          }),
      }).pipe(Layer.provideMerge(TestHost.layer()));

      const play = yield* HtmlPlay.make(DeleteGroupDialog, { group, layout }).pipe(
        Effect.provide(services),
      );

      const remove = HtmlLocator.role("button", { name: "Delete group" });

      yield* play.click(remove);
      yield* play.expect(Locator.text("Check your connection")).toExist();
      yield* play.expect(HtmlLocator.role("dialog", { name: "Delete the Tools group?" })).toExist();
      yield* play.expect(remove).toBeDisabled(false);
      assert.deepEqual(play.root.emitted, []);
      assert.deepEqual(changes, []);

      yield* play.click(remove);
      assert.deepEqual(play.root.emitted, [{ _tag: "Closed" }]);
      assert.deepEqual(changes, [{ ...layout, groups: [otherGroup] }]);
    });
  }),
);
