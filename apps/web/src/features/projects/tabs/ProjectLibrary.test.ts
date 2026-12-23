import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testPreferences } from "../../fleet/testFleet.ts";
import { itemId, savedFile, savedItem, testLibraryHub } from "../../library/testLibrary.ts";
import { orchard, workshop } from "../../sessions/testSessions.ts";
import { ProjectLibrary } from "./ProjectLibrary.ts";

const project = ProjectId.make(orchard);

const open = Effect.fnUntraced(function* (projects: ReadonlyArray<string>) {
  const { layer } = yield* testLibraryHub(
    projects.map((of, index) =>
      savedItem(index + 1, {
        title: `Report ${index + 1}`,
        kind: "document",
        files: [savedFile("report.md")],
        project: of,
      }),
    ),
  );

  const preferences = yield* testPreferences;

  const play = yield* HtmlPlay.make(ProjectLibrary, { owner: "tester", project }).pipe(
    Effect.provide(yield* Layer.build(Layer.merge(layer, preferences.layer))),
  );

  yield* TestHost.settle;

  return play;
});

test(
  "a project's Library tab lists its own items newest first, and each opens beside the rest of the project's",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* open([orchard, workshop, orchard, orchard]);

      assert.deepEqual(
        play.root.all(HtmlLocator.role("link")).map(({ attrs }) => attrs?.href),
        [
          AppRoute.Library.href({ search: { projects: [project] } }),
          ...[1, 3, 4].map((index) => `/library/${itemId(index)}?project=${project}`),
        ],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project without Library items says how to add one",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* open([workshop]);
      assert(
        play.root.query(
          Locator.text("No items yet. Save one from the Library, or ask an agent to."),
        ),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
