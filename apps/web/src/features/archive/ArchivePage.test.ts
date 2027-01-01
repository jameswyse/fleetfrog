import { DateTime, Effect, Exit, Layer } from "effect";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { keepTextMenu } from "#/ui/keepTextMenu.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkout,
  featureCheckout,
  fleet,
  machine,
  repository,
} from "../actions/testActionTargets.ts";
import { button, connectedFleet, live, noRuns, pressEscape } from "../cleanup/testCleanupDialog.ts";
import { actionButtons } from "../library/browse/mounts.ts";
import { menuAction, openRowMenu, pickRowAction } from "../repositories/shelf/testShelf.ts";
import { ArchivePage } from "./ArchivePage.ts";
import { savedAt } from "./savedCopy.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

const at = DateTime.makeUnsafe(0);
const archiveProps = { route: AppRoute.Archive() };
const router = Router.memory({ ...routing, url: AppRoute.Archive.href() });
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

const sharedEntry = {
  repositoryKey: repository.key,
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

const secondEntry = {
  ...sharedEntry,
  record: {
    ...sharedEntry.record,
    id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
    originalPath: "/work/another",
  },
};

assert(machine.connection._tag === "Online");

const sharing = {
  ...machine,
  connection: {
    ...machine.connection,
    capabilities: { ...machine.connection.capabilities, sharedArchive: true },
  },
};

const deleting = {
  ...sharing,
  id: MachineId.make("aaaaaaaa-0000-4000-8000-000000000001"),
  customName: "Barn",
  connection: {
    ...sharing.connection,
    capabilities: { ...sharing.connection.capabilities, deletesArchives: true },
  },
};

const stalled = {
  ...deleting,
  id: MachineId.make("aaaaaaaa-0000-4000-8000-000000000002"),
  customName: "Mill",
};

const machineChoice = (name: string) => HtmlLocator.role("combobox", { name });

const sharedFleet: Fleet = { ...fleet, machines: [sharing, deleting], sharedArchiveCount: 2 };

const openArchive = Effect.fnUntraced(function* (initial: Fleet) {
  const connected = yield* connectedFleet(initial);
  const settle = TestHost.settle.pipe(Effect.provide(connected.context));

  const play = yield* HtmlPlay.make(ArchivePage, archiveProps).pipe(
    Effect.provide(Layer.merge(Layer.succeedContext(connected.context), router)),
  );

  const pick = (row: string, action: string) =>
    pickRowAction(play, row, action).pipe(Effect.provide(connected.context));

  const readShared = Effect.fnUntraced(function* (
    page:
      | { readonly _tag: "Failed"; readonly message: string }
      | { readonly _tag: "Available"; readonly entries: ReadonlyArray<typeof sharedEntry> },
  ) {
    yield* settle;
    const request = yield* connected.next;
    assert(request.tag === "ReviewSharedArchive");
    yield* connected.write({
      _tag: "Exit",
      clientId: 0,
      requestId: request.id,
      exit: Exit.succeed(
        page._tag === "Failed" ? page : { ...page, share: machine.id, review: null },
      ),
    });
    yield* settle;

    return request.payload;
  });

  return { ...connected, play, pick, readShared };
});

const openSaved = Effect.fnUntraced(function* (
  machines: ReadonlyArray<Machine>,
  entries: ReadonlyArray<typeof sharedEntry>,
) {
  const opened = yield* openArchive({ ...sharedFleet, machines });

  yield* opened.readShared({ _tag: "Available", entries });

  for (let asked = 1; asked < machines.length; asked++) {
    yield* opened.next;
  }

  return opened;
});

test(
  "new shared copies refresh the list without losing an open restore form",
  testEffect(() =>
    Effect.gen(function* () {
      const initial: Fleet = { ...sharedFleet, machines: [sharing], sharedArchiveCount: 1 };
      const { play, pick, readShared, update } = yield* openArchive(initial);
      const input = HtmlLocator.role("textbox", { name: "New folder" });

      assert.match(yield* readShared({ _tag: "Available", entries: [sharedEntry] }), {
        machineId: machine.id,
        path: "",
      });
      yield* pick("shop on studio", "Restore…");
      yield* play.change(machineChoice("Restore on"), sharing.id);
      yield* play.type(input, "~/Projects/new-name");
      yield* update({ ...initial, sharedArchiveCount: 2 });
      yield* readShared({ _tag: "Available", entries: [secondEntry, sharedEntry] });
      yield* play.expect(Locator.text("/work/another")).toExist();
      assert.equal(HtmlLocator.value(play.root.get(input)), "~/Projects/new-name");
      assert.equal(play.root.query(HtmlLocator.role("checkbox")), undefined);
    }),
  ),
);

test(
  "every machine is asked for saved copies, and one that fails or stalls doesn't hold them up",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, readShared } = yield* openArchive({
        ...sharedFleet,
        machines: [sharing, deleting, stalled],
      });

      yield* readShared({ _tag: "Failed", message: "The share isn't mounted." });
      yield* play.expect(Locator.text("Checking the shared archive…")).toExist();
      yield* readShared({ _tag: "Available", entries: [sharedEntry] });
      yield* play.expect(button("Actions for shop on studio")).toExist();
      yield* play.expect(Locator.text("The share isn't mounted.")).toBeAbsent();
    }),
  ),
);

test(
  "local archives show while the shared one stalls, which then says it can't be read",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, play } = yield* openArchive({
        ...archives,
        machines: [{ ...deleting, id: machine.id, archiveFolder: "/archive" }],
        sharedArchiveCount: 2,
      });

      yield* play.expect(button("Actions for shop on Barn")).toExist();
      yield* play.expect(Locator.text("Checking the shared archive…")).toExist();
      yield* TestClock.adjust("20 seconds");
      yield* TestHost.settle.pipe(Effect.provide(context));
      assert(
        play.root.query(
          Locator.text(
            "Couldn't read the 2 copies in the shared archive. No machine answered in time.",
          ),
        ),
      );
    }),
  ),
);

test(
  "a shared archive that can't be read never looks empty and can be retried",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, readShared } = yield* openArchive({
        ...sharedFleet,
        machines: [deleting],
        sharedArchiveCount: 1,
      });

      const failure = Locator.text("The share isn't mounted.");

      yield* readShared({ _tag: "Failed", message: "The share isn't mounted." });
      yield* play.expect(failure).toExist();
      yield* play.expect(Locator.text("Nothing is archived.")).toBeAbsent();
      yield* play.click(button("Try again"));
      yield* readShared({ _tag: "Available", entries: [secondEntry] });
      yield* play.expect(failure).toBeAbsent();
      yield* play.expect(button("Actions for another on studio")).toExist();
    }),
  ),
);

test(
  "restoring a saved copy waits for the person to choose the machine, and starts once",
  testEffect(() =>
    Effect.gen(function* () {
      const { next, pick, play } = yield* openSaved([sharing, deleting], [sharedEntry]);

      yield* pick("shop on studio", "Restore…");
      yield* play.expect(button("Restore copy")).toHaveAttribute("disabled", "");
      yield* play.expect(HtmlLocator.role("textbox", { name: "New folder" })).toBeAbsent();
      yield* play.expect(Locator.text(`Saved ${savedAt(sharedEntry.record)}`)).toExist();
      yield* play.change(machineChoice("Restore on"), deleting.id);
      yield* play.click(button("Restore copy"));
      assert.match(yield* next, {
        tag: "StartBatch",
        payload: {
          request: {
            _tag: "Targeted",
            runs: [
              {
                machineId: deleting.id,
                request: { _tag: "RestoreArchive", path: "/work/shop" },
              },
            ],
          },
        },
      });
      yield* play.expect(machineChoice("Restore on")).toBeAbsent();
      yield* play.expect(button("Starting…")).toHaveAttribute("disabled", "");
    }),
  ),
);

test(
  "deleting a saved copy offers the machines that can, and waits for the person to choose",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next, pick, play } = yield* openSaved(
        [sharing, deleting, stalled],
        [sharedEntry],
      );

      yield* pick("shop on studio", "Delete permanently");
      yield* play.expect(button("Delete 1 copy")).toHaveAttribute("disabled", "");
      assert.deepEqual(
        play.root.all(Locator.inside(dialog, Locator.tag("option"))).map(Locator.textOf),
        ["Choose a machine", "Barn", "Mill"],
      );
      yield* play.change(machineChoice("Delete using"), stalled.id);
      yield* play.click(button("Delete 1 copy"));
      assert.match(yield* next, {
        tag: "StartBatch",
        payload: {
          request: {
            _tag: "Targeted",
            runs: [
              {
                machineId: stalled.id,
                request: { _tag: "DeleteArchive", record: { id: sharedEntry.record.id } },
              },
            ],
          },
        },
      });
      yield* play.expect(button("Cancel")).toHaveAttribute("disabled", "");
      yield* pressEscape.pipe(Effect.provide(context));
      yield* play.expect(dialog).toHaveCount(1);
    }),
  ),
);

test(
  "a starting deletion keeps its dialog until the hub answers, even if the share drops out",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next, pick, play, update, write } = yield* openSaved(
        [deleting],
        [sharedEntry],
      );

      yield* pick("shop on studio", "Delete permanently");
      yield* play.change(machineChoice("Delete using"), deleting.id);
      yield* play.click(button("Delete 1 copy"));
      const sent = yield* next;
      assert(sent.tag === "StartBatch");
      yield* update({
        ...sharedFleet,
        machines: [{ ...deleting, connection: { _tag: "Offline", lastSeenAt: at } }],
      });
      yield* TestHost.settle.pipe(Effect.provide(context));
      yield* play.expect(button("Starting…")).toExist();
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed({ batchId: BatchId.make("aaaaaaaa-0000-4000-8000-000000000077") }),
      });
      yield* play.expect(dialog).toBeAbsent();
    }),
  ),
);

test(
  "reviewing several saved copies excludes every selection from matching copies",
  testEffect(() =>
    Effect.gen(function* () {
      const { next, play } = yield* openSaved([deleting], [sharedEntry, secondEntry]);
      const matching = Locator.text("Another saved copy had the same files when saved");

      yield* play.click(HtmlLocator.role("checkbox", { name: /Select .*shop/ }));
      yield* play.click(button("Delete 1 copy…"));
      yield* play.expect(matching).toExist();
      yield* play.click(button("Cancel"));
      yield* play.click(HtmlLocator.role("checkbox", { name: /Select .*another/ }));
      yield* play.click(button("Delete 2 copies…"));
      yield* play.expect(matching).toBeAbsent();
      yield* play.expect(button("Delete 2 copies")).toHaveAttribute("disabled", "");
      yield* play.change(machineChoice("Delete using"), deleting.id);
      yield* play.click(button("Delete 2 copies"));
      assert.match(yield* next, {
        tag: "StartBatch",
        payload: {
          request: {
            _tag: "Targeted",
            runs: [
              {
                machineId: deleting.id,
                request: { _tag: "DeleteArchive", record: { id: sharedEntry.record.id } },
              },
              {
                machineId: deleting.id,
                request: { _tag: "DeleteArchive", record: { id: secondEntry.record.id } },
              },
            ],
          },
        },
      });
    }),
  ),
);

test("Archive distinguishes a missing snapshot from an empty list", () => {
  const archive = HtmlScene.start(ArchivePage, archiveProps);
  assert(archive.query(Locator.attr("data-loading", "page")));
  archive.loaded("hub", live(fleet)).loaded("runs", noRuns);
  assert(archive.query(Locator.text("Nothing is archived")));
  archive
    .props({ route: AppRoute.Archive({ search: { kind: "shared" } }) })
    .loaded("hub", live({ ...fleet, sharedArchiveCount: 2 }));
  assert(archive.query(Locator.text("Couldn't read the 2 copies in the shared archive.")));

  for (const empty of ["Nothing is archived", "No matches", "0 items"]) {
    assert(!archive.query(Locator.text(empty)));
  }
});

test("search, kind and machine narrow local and shared copies together", () => {
  const archive = HtmlScene.start(ArchivePage, archiveProps)
    .loaded(
      "hub",
      live({
        ...archives,
        machines: [{ ...machine, archiveFolder: "/archive" }, deleting],
        sharedArchiveCount: 2,
      }),
    )
    .loaded("runs", noRuns)
    .loaded("shared", [sharedEntry, { ...secondEntry, sourceId: deleting.id, sourceName: "Barn" }]);

  archive.expectMount(keepTextMenu({})).expectMount(actionButtons({}));

  const rows = () =>
    archive
      .all(HtmlLocator.role("button", { name: /^Actions for/ }))
      .map((row) => row.attrs?.["aria-label"]);

  const filtered = (route: ReturnType<typeof AppRoute.Archive>) => {
    archive.props({ route });

    return rows();
  };

  assert.deepEqual(rows(), [
    "Actions for shop on studio",
    "Actions for another on Barn",
    "Actions for shop on studio",
  ]);
  assert.deepEqual(filtered(AppRoute.Archive({ search: { q: "ANOTHER barn" } })), [
    "Actions for another on Barn",
  ]);
  assert.deepEqual(filtered(AppRoute.Archive({ search: { kind: "local" } })), [
    "Actions for shop on studio",
  ]);
  assert.deepEqual(
    filtered(AppRoute.Archive({ search: { kind: "shared", machine: machine.id } })),
    ["Actions for shop on studio"],
  );
  assert.deepEqual(filtered(AppRoute.Archive({ search: { q: "nothing like this" } })), []);
  assert(archive.query(Locator.text("No matches.")));
  assert(archive.query(button("Show all")));
});

test(
  "the Shared archive filter stays visible after the last shared copy is deleted",
  testEffect(() =>
    Effect.gen(function* () {
      const { context } = yield* connectedFleet(archives);

      const play = yield* HtmlPlay.make(ArchivePage, {
        route: AppRoute.Archive({ search: { kind: "shared" } }),
      }).pipe(Effect.provide(Layer.merge(Layer.succeedContext(context), router)));

      yield* play.expect(Locator.text("No matches.")).toExist();
      assert(play.root.query(Locator.text("Shared archive")));
    }),
  ),
);

test(
  "two saves of the same repo are told apart by when they were saved",
  testEffect(() =>
    Effect.gen(function* () {
      const later = {
        ...sharedEntry,
        record: {
          ...sharedEntry.record,
          id: secondEntry.record.id,
          archivedAt: DateTime.add(sharedEntry.record.archivedAt, { minutes: 1 }),
        },
      };

      const { play } = yield* openSaved([deleting], [later, sharedEntry]);
      const [newer, older] = [savedAt(later.record), savedAt(sharedEntry.record)];

      assert.notEqual(newer, older);
      assert.deepEqual(
        play.root.all(HtmlLocator.role("checkbox")).map(({ attrs }) => attrs?.["aria-label"]),
        [`Select shop from studio, saved ${newer}`, `Select shop from studio, saved ${older}`],
      );
    }),
  ),
);

test(
  "Archive lists a linked worktree with its main checkout and unarchives only the main path",
  testEffect(() =>
    Effect.gen(function* () {
      const { next, pick, play } = yield* openArchive(archives);

      yield* play.expect(button("Actions for shop on studio")).toHaveCount(1);
      assert(play.root.query(Locator.text("/work/shop")));
      assert(play.root.all(Locator.text("2 linked worktrees")).length > 0);
      yield* pick("shop on studio", "Unarchive");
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
      const { context, next, pick, play } = yield* openArchive(archives);

      yield* pick("shop on studio", "Move to the trash…");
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
  "an offline machine's archived checkouts can't be unarchived or trashed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openArchive({
        ...archives,
        machines: [{ ...machine, connection: { _tag: "Offline", lastSeenAt: at } }],
      });

      assert(play.root.query(Locator.text("Machine offline")));
      yield* openRowMenu(play, "shop on studio");

      for (const name of ["Unarchive", "Move to the trash…"]) {
        yield* play.expect(menuAction(name)).toHaveAttribute("aria-disabled", "true");
      }
    }),
  ),
);

test(
  "forgetting an unavailable archived checkout removes only the displayed reading",
  testEffect(() =>
    Effect.gen(function* () {
      const { next, pick, play } = yield* openArchive({
        ...archives,
        archive: [
          {
            ...repository,
            checkouts: [{ machineId: machine.id, checkout: { ...archived, unavailable: true } }],
          },
        ],
      });

      yield* pick("shop on studio", "Forget checkout…");
      assert(play.root.query(Locator.text("Your files stay where they are")));
      yield* play.click(button("Forget checkout"));
      assert.match(yield* next, {
        tag: "ForgetCheckout",
        payload: { machineId: machine.id, path: archived.path, scannedAt: archived.scannedAt },
      });
    }),
  ),
);
