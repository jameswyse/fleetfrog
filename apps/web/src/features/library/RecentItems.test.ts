import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { orchard, workshop } from "../sessions/testSessions.ts";
import { RecentItems } from "./RecentItems.ts";
import { itemId, savedFile, savedItem, testLibraryHub } from "./testLibrary.ts";

test(
  "a project shows its five newest items and links to all of them",
  testEffect(() =>
    Effect.gen(function* () {
      const project = ProjectId.make(orchard);

      const { layer } = yield* testLibraryHub(
        [7, 3, 1, 6, 2, 5, 4].map((index) =>
          savedItem(index, {
            title: `Report ${index}`,
            kind: "document",
            files: [savedFile("report.md")],
            project: index === 2 ? workshop : orchard,
          }),
        ),
      );

      const play = yield* HtmlPlay.make(RecentItems, { owner: "tester", project }).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      yield* TestHost.settle;

      assert.deepEqual(
        play.root.all(HtmlLocator.role("link")).map(({ attrs }) => attrs?.href),
        [
          AppRoute.Library.href({ search: { projects: [project] } }),
          ...[1, 3, 4, 5, 6].map((index) => `/library/${itemId(index)}?project=${project}`),
        ],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
