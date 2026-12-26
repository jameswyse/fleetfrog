import { Effect, Layer } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testPreferences } from "../../fleet/testFleet.ts";
import { itemId, savedFile, savedItem, testLibraryHub } from "../../library/testLibrary.ts";
import { orchard, workshop } from "../../sessions/testSessions.ts";
import { openProjectTab } from "../testProjectTab.ts";
import { ProjectLibrary } from "./ProjectLibrary.ts";

const project = ProjectId.make(orchard);

const open = Effect.fnUntraced(function* (projects: ReadonlyArray<string>) {
  const { layer, uploads } = yield* testLibraryHub(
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

  return yield* openProjectTab(
    Layer.mergeAll(layer, uploads, preferences.layer),
    { tab: "library" },
    (h, route) => ProjectLibrary(h, { props: { owner: "tester", route } }),
  );
});

test(
  "a project's Library tab lists its own items newest first, and each opens beside the rest of the project's",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open([orchard, workshop, orchard, orchard]);

      assert.deepEqual(
        play.root.all(HtmlLocator.role("link")).map(({ attrs }) => attrs?.href),
        [1, 3, 4].map((index) => `/library/${itemId(index)}?project=${project}`),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing a type narrows the project's items and stays on the project",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, history } = yield* open([orchard, workshop, orchard]);
      yield* play.click(HtmlLocator.role("button", { name: "Filters" }));
      yield* play.click(HtmlLocator.role("button", { name: "Type" }));
      yield* play.click(HtmlLocator.role("button", { name: /^Documents\s*2$/u }));
      yield* TestHost.settle;

      assert.equal(history.entries().at(-1), `/projects/${orchard}?tab=library&type=documents`);
      assert.equal(play.root.all(HtmlLocator.role("link")).length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project without Library items offers to save one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* open([workshop]);
      assert(play.root.query(Locator.text("No items yet")));
      assert.equal(play.root.all(HtmlLocator.role("button", { name: "Save item" })).length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
