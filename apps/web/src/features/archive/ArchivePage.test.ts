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
import { SharedArchive, ReviewSharedArchive } from "./SharedArchive.ts";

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

test("new shared copies refresh the list without losing an open restore form", () => {
  const props = { machines: [machine] as const, sources: [machine], count: 1 };

  const entry = {
    sourceId: machine.id,
    sourceName: "studio",
    record: {
      id: machine.id,
      share: machine.id,
      originalPath: checkout.path,
      archivedAt: machine.pairedAt,
      review: {
        beforeBytes: 10,
        keptBytes: 8,
        files: 1,
        excluded: [],
        kept: [],
        fingerprint: "a".repeat(64),
      },
      filesHash: "a".repeat(64),
      bundleHash: "b".repeat(64),
      storedBytes: 16,
    },
  };

  const page = { _tag: "Available" as const, share: machine.id, review: null, entries: [entry] };
  const scene = HtmlScene.start(SharedArchive, props).resolve(ReviewSharedArchive, page);
  const input = HtmlLocator.role("textbox", { name: "New folder" });
  scene.click(button("Restore…")).type(input, "~/Projects/new-name");
  scene.props({ ...props });
  assert.equal(scene.pending.length, 0);
  scene.props({ ...props, count: 2 });
  scene.expectExact(ReviewSharedArchive.make({ machineId: machine.id, path: "" }));

  const second = {
    ...entry,
    record: {
      ...entry.record,
      id: "bbbbbbbb-0000-4000-8000-000000000000",
      originalPath: "/work/another",
    },
  };

  scene.resolve(ReviewSharedArchive, { ...page, entries: [second, entry] });
  assert(scene.query(Locator.text("/work/another")));
  assert.equal(HtmlLocator.value(scene.get(input)), "~/Projects/new-name");
});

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
