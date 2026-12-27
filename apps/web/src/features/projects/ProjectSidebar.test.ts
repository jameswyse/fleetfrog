import { Effect, Layer, Stream } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { sharedElement } from "#/ui/sharedElement.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testPreferences } from "../fleet/testFleet.ts";
import { ArrangeGroups, SaveGroups } from "../groups/groupCommands.ts";
import { TrackGroupDrag } from "../groups/groupDrag.ts";
import { ReadFolds } from "../overview/sidebarFolds.ts";
import { ProjectSidebar } from "./ProjectSidebar.ts";
import { snapshot, projectId, other } from "./testProjects.ts";

import type { Snapshot } from "./directoryModel.ts";

const props = {
  snapshot,
  projectId,
  owner: "tester",
  overviewUrl: AppRoute.Projects.href(),
  blocked: false,
};

const garden = { id: other, name: "Garden", color: "green", icon: null } as const;

const openSidebar = (appearances: Snapshot["directory"]["appearances"]) =>
  Effect.gen(function* () {
    const { layer } = yield* testPreferences;

    const context = yield* Layer.build(
      Layer.mergeAll(
        layer,
        LiveFleet.toLayer(() => Stream.never),
        Layer.mock(OwnerClient, {}),
        Layer.mock(SaveGroups, {}),
        Layer.mock(ArrangeGroups, {}),
      ),
    );

    return yield* HtmlPlay.make(ProjectSidebar, {
      ...props,
      snapshot: { ...snapshot, directory: { revision: 1, groups: [garden], appearances } },
    }).pipe(Effect.provide(context));
  });

const orchard = HtmlLocator.role("link", { name: `Orchard · ${projectId}` });
const gardenHeading = HtmlLocator.role("button", { name: /Garden/ });

test(
  "search finds a project in a folded group, which folds again afterwards",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* openSidebar([{ projectId, groupId: other, icon: null, revision: 1 }]);
      const search = HtmlLocator.role("searchbox", { name: "Search projects" });

      yield* play.click(gardenHeading);
      yield* play.expect(orchard).toBeAbsent();
      yield* play.type(search, "orchard");
      yield* play.expect(orchard).toExist();
      assert.equal(play.root.get(gardenHeading).attrs?.["aria-disabled"], "true");
      yield* play.type(search, "");
      assert(!play.root.query(orchard));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("the sidebar restores a fold unless it hides the current project", () => {
  const grouped = {
    ...snapshot,
    directory: {
      revision: 1,
      groups: [garden],
      appearances: [{ projectId, groupId: other, icon: null, revision: 1 }],
    },
  };

  const sidebar = (current: string) =>
    HtmlScene.start(ProjectSidebar, { ...props, snapshot: null, projectId: current })
      .loaded("preferences", defaultPreferences)
      .resolve(ReadFolds, [other])
      .props({ ...props, snapshot: grouped, projectId: current });

  assert(!sidebar(other).query(orchard));
  assert(sidebar(projectId).query(orchard));
});

const inGarden = {
  ...snapshot,
  directory: { revision: 3, groups: [garden], appearances: [] },
};

const from = { list: "ungrouped", index: 0 };

test("an empty group appears only while a project is dragged, so it can be dropped there", () => {
  const scene = HtmlScene.start(ProjectSidebar, { ...props, snapshot: inGarden }).loaded(
    "preferences",
    defaultPreferences,
  );

  assert(!scene.query(gardenHeading));
  scene.mounted(TrackGroupDrag, { _tag: "Started", id: projectId, from });
  assert(scene.query(gardenHeading));
  scene
    .expectMount(sharedElement({ name: `projects-${other}` }))
    .mounted(TrackGroupDrag, { _tag: "Cancelled", id: projectId });
  assert(!scene.query(gardenHeading));
});

for (const [appearance, to, change] of [
  [
    { icon: "leaf", revision: 2, groupId: null },
    { list: other, index: 0 },
    { icon: "leaf", revision: 2, groupId: other },
  ],
  [
    { icon: "leaf", revision: 2, groupId: other },
    { list: "ungrouped", index: 1 },
    { icon: "leaf", revision: 2, groupId: null },
  ],
  [{ icon: "leaf", revision: 2, groupId: null }, { list: "ungrouped", index: 1 }, null],
] as const) {
  test(`dropping a project ${change === null ? "back in its own group changes nothing" : change.groupId === null ? "outside every group takes it out of its group" : "into a group preserves its icon and checks the current revision"}`, () => {
    const scene = HtmlScene.start(ProjectSidebar, {
      ...props,
      snapshot: {
        ...snapshot,
        directory: {
          revision: 3,
          groups: [garden],
          appearances: [{ projectId, ...appearance }],
        },
      },
    }).loaded("preferences", defaultPreferences);

    scene.mounted(TrackGroupDrag, {
      _tag: "Dropped",
      id: projectId,
      from: { list: appearance.groupId ?? "ungrouped", index: 0 },
      to,
    });
    assert.deepEqual(
      scene.current.emitted,
      change === null
        ? []
        : [
            {
              _tag: "Submitted",
              submission: {
                _tag: "Directory",
                change: { _tag: "SetAppearance", projectId, ...change },
              },
            },
          ],
    );
  });
}

test(
  "the menu key offers a project's actions, and moves it to a group without dragging",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* openSidebar([{ projectId, groupId: null, icon: "leaf", revision: 2 }]);
      const item = (name: string) => HtmlLocator.role("menuitem", { name });

      yield* play.focus(orchard);
      yield* play.press("ContextMenu");
      yield* play.expect(item("Delete project")).toExist();
      yield* play.focus(item("Move to group"));
      yield* play.press("ArrowRight");
      yield* play.click(HtmlLocator.role("menuitemradio", { name: "Garden" }));
      yield* play.expect(item("Delete project")).toBeAbsent();
      assert.match(play.root.emitted.at(-1), {
        submission: { change: { projectId, groupId: other, icon: "leaf", revision: 2 } },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "previewing Last commit in the sidebar reads repositories before Apply",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* openSidebar([]);
      assert.equal(play.root.entry(LiveFleet, { repositories: true }), undefined);
      play.root.send({
        _tag: "Previewed",
        preview: {
          view: { ...defaultPreferences.projects, sort: { by: "activity", descending: true } },
          groups: { groups: [garden], members: {} },
        },
      });
      yield* TestHost.settle;
      assert(play.root.entry(LiveFleet, { repositories: true }));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
