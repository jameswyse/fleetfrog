import { Effect, Layer, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testPreferences } from "../fleet/testFleet.ts";
import { ArrangeGroups, DeleteGroup, SaveGroup } from "../groups/groupCommands.ts";
import { Message, ProjectSidebar } from "./ProjectSidebar.ts";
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
        Layer.mock(SaveGroup, {}),
        Layer.mock(DeleteGroup, {}),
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
      yield* play.type(search, "");
      assert(!play.root.query(orchard));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an empty group appears only while a project is dragged, so it can be dropped there",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* openSidebar([]);

      yield* play.expect(gardenHeading).toBeAbsent();
      yield* play.fire(orchard, "dragstart");
      yield* play.expect(gardenHeading).toExist();
      yield* play.fire(orchard, "dragend");
      assert(!play.root.query(gardenHeading));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("dropping a project into a group preserves its icon and checks the current revision", () => {
  const scene = Story.start(ProjectSidebar, {
    ...props,
    snapshot: {
      ...snapshot,
      directory: {
        revision: 3,
        groups: [{ id: other, name: "Garden", icon: null, color: null }],
        appearances: [{ projectId, revision: 2, icon: "leaf", groupId: null }],
      },
    },
  });

  scene
    .loaded("preferences", defaultPreferences)
    .keepPending("fleet")
    .send(Message.StartedDrag({ id: projectId }))
    .send(Message.Dropped({ groupId: other }));
  assert.deepEqual(scene.current.emitted, [
    {
      _tag: "Submitted",
      submission: {
        _tag: "Directory",
        change: { _tag: "SetAppearance", projectId, icon: "leaf", revision: 2, groupId: other },
      },
    },
  ]);
});
