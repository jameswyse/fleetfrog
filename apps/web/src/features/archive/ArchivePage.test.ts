import { DateTime, Effect, Layer, Stream } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkout,
  featureCheckout,
  fleet,
  machine,
  repository,
} from "../actions/testActionTargets.ts";
import { button, connectedFleet, live, noRuns, pressEscape } from "../cleanup/testCleanupDialog.ts";
import { ArchivePage } from "./ArchivePage.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const session = CurrentSession.toLayer(() =>
  Stream.make({
    _tag: "Open",
    preferences: defaultPreferences,
    repositoryLayout: unsavedRepositoryLayout,
  } as const),
);

const at = DateTime.makeUnsafe(0);
const archiveProps = { route: AppRoute.Archive() };
const dialog = HtmlLocator.role("dialog");

const archived = {
  ...checkout,
  path: "/archive/shop",
  placement: { _tag: "Archive", archivedAt: at, originalPath: "/work/shop" },
} as const;

const archives: Fleet = {
  ...fleet,
  machines: [{ ...machine, archiveFolder: "/archive" }],
  repositories: [],
  archive: [
    {
      ...repository,
      checkouts: [
        { machineId: machine.id, checkout: archived },
        { machineId: machine.id, checkout: featureCheckout },
      ],
    },
  ],
};

test("Archive distinguishes a missing snapshot from an empty list", () => {
  const archive = HtmlScene.start(ArchivePage, archiveProps);
  assert(archive.query(Locator.attr("data-loading", "page")));
  archive.loaded("hub", live(fleet)).loaded("runs", noRuns);
  assert(archive.query(Locator.text("Nothing is archived")));
  assert(!archive.query(Locator.text("Shared archive offline")));
  archive.loaded("hub", live({ ...fleet, sharedArchiveCount: 2 }));
  assert(archive.query(Locator.text("Shared archive offline")));
  assert(!archive.query(Locator.text("Nothing is archived")));
});

test(
  "Archive lists a linked worktree with its main checkout and unarchives only the main path",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next } = yield* connectedFleet(archives);

      const play = yield* HtmlPlay.make(ArchivePage, archiveProps).pipe(
        Effect.provide(Layer.merge(Layer.succeedContext(context), session)),
      );

      yield* play.expect(button("Unarchive")).toHaveCount(1);
      assert(play.root.query(Locator.text("/work/shop")));
      assert(play.root.query(Locator.text("With 2 linked worktrees")));
      yield* play.click(button("Unarchive"));
      assert.match(yield* next, {
        tag: "StartBatch",
        payload: {
          request: {
            _tag: "Targeted",
            runs: [{ machineId: machine.id, request: { _tag: "Unarchive", path: archived.path } }],
          },
        },
      });
    }),
  ),
);

test(
  "Archive inspects the archived path before moving it to the trash and Escape cancels",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next } = yield* connectedFleet(archives);

      const play = yield* HtmlPlay.make(ArchivePage, archiveProps).pipe(
        Effect.provide(Layer.merge(Layer.succeedContext(context), session)),
      );

      yield* play.click(button("Move to the trash…"));
      assert.match(yield* next, {
        tag: "InspectCheckout",
        payload: { machineId: machine.id, path: archived.path, worktree: null },
      });
      yield* play.expect(dialog).toHaveCount(1);
      yield* pressEscape.pipe(Effect.provide(context));
      yield* play.expect(dialog).toBeAbsent();
    }),
  ),
);

test(
  "an offline machine offers no actions on its archived checkouts",
  testEffect(() =>
    Effect.gen(function* () {
      const { context } = yield* connectedFleet({
        ...archives,
        machines: [{ ...machine, connection: { _tag: "Offline", lastSeenAt: at } }],
      });

      const archive = yield* HtmlPlay.make(ArchivePage, archiveProps).pipe(
        Effect.provide(Layer.merge(Layer.succeedContext(context), session)),
      );

      assert(archive.root.query(Locator.text("Machine offline")));
      assert.equal(archive.root.query(button("Unarchive")), undefined);
      assert.equal(archive.root.get(button("Move to the trash…")).attrs?.disabled, "");
    }),
  ),
);

test(
  "forgetting an unavailable archived checkout removes only the displayed reading",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next } = yield* connectedFleet({
        ...archives,
        archive: [
          {
            ...repository,
            checkouts: [{ machineId: machine.id, checkout: { ...archived, unavailable: true } }],
          },
        ],
      });

      const play = yield* HtmlPlay.make(ArchivePage, archiveProps).pipe(
        Effect.provide(Layer.merge(Layer.succeedContext(context), session)),
      );

      yield* play.expect(button("Unarchive")).toBeAbsent();
      yield* play.expect(button("Move to the trash…")).toBeAbsent();
      yield* play.click(button("Forget checkout…"));
      assert(play.root.query(Locator.text("Your files stay where they are")));
      yield* play.click(button("Forget checkout"));
      assert.match(yield* next, {
        tag: "ForgetCheckout",
        payload: { machineId: machine.id, path: archived.path, scannedAt: archived.scannedAt },
      });
    }),
  ),
);
