import { DateTime, Effect, Exit, Layer, Queue, Schema, Stream, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Hub, LiveFleet, LiveRuns, type HubState } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import {
  BatchRequest,
  maximumBatchRuns,
  RunId,
  type ActionRun,
} from "@fleetfrog/protocol/domain/activity";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { TrashId, type TrashedCheckout } from "@fleetfrog/protocol/domain/trash";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkout,
  checkoutWith,
  featureCheckout,
  fleet,
  machine,
  mainGit,
  repository,
} from "../actions/testActionTargets.ts";
import { ArchivePage } from "./ArchivePage.ts";
import { PurgeDialog, purgeSelection } from "./PurgeDialog.ts";
import { batchId, button, connectedHub, pressEscape } from "./testCleanupDialog.ts";
import { trashEntries } from "./trashEntries.ts";
import { TrashPage } from "./TrashPage.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const at = DateTime.makeUnsafe(0);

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

const trashed: TrashedCheckout = {
  id: TrashId.make("aaaaaaaa-0000-4000-8000-000000000011"),
  originalPath: checkout.path,
  identity: checkout.identity,
  directoryName: "shop",
  branch: "main",
  lastCommit: null,
  trashedAt: at,
  sizeBytes: 4096,
  worktrees: [],
};

const trash: Fleet = { ...fleet, machines: [{ ...machine, trash: [trashed] }] };

const branch = {
  name: "topic",
  sha: "123456789",
  ref: "refs/fleetfrog/deleted/1/topic",
  subject: "Change theme",
  deletedAt: DateTime.makeUnsafe(1),
};

const stash = {
  ref: "refs/fleetfrog/stashes/2/0",
  message: "Unsaved changes",
  sha: "987654321",
  droppedAt: DateTime.makeUnsafe(2),
};

const withRefs: Fleet = {
  ...trash,
  repositories: [
    {
      ...repository,
      checkouts: [
        {
          machineId: machine.id,
          checkout: checkoutWith({
            ...mainGit,
            deletedBranches: { items: [branch], total: 1 },
            droppedStashes: { items: [stash], total: 1 },
          }),
        },
      ],
    },
  ],
};

const live = (value: Fleet): HubState => ({
  status: "Live",
  outdated: false,
  snapshot: { fleet: value, receivedAt: at },
});

const noRuns = { active: [], activeBatches: [], latest: [] };
const archiveProps = { route: AppRoute.Archive() };
const trashProps = { route: AppRoute.Trash() };
const dialog = HtmlLocator.role("dialog");

const setup = Effect.fnUntraced(function* (initial: Fleet) {
  const { layer, next, write } = yield* connectedHub;
  const hub = yield* SubscriptionRef.make(live(initial));

  const context = yield* Layer.build(
    Layer.mergeAll(
      layer,
      TestHost.layer(),
      LiveFleet.toLayer(() => SubscriptionRef.changes(hub)),
      LiveRuns.toLayer(() => Stream.make(noRuns)),
    ),
  );

  return { context, next, write, update: (value: Fleet) => SubscriptionRef.set(hub, live(value)) };
});

test("Archive and Trash distinguish a missing snapshot from empty lists", () => {
  const archive = HtmlScene.start(ArchivePage, archiveProps);
  const bin = HtmlScene.start(TrashPage, trashProps);

  for (const scene of [archive, bin]) {
    assert(scene.query(Locator.text("Waiting for the hub…")));
  }

  archive.loaded("hub", live(fleet)).loaded("runs", noRuns);
  bin.loaded("hub", live(fleet)).loaded("runs", noRuns);
  assert(archive.query(Locator.text("Nothing is archived")));
  assert.equal(
    archive.get(HtmlLocator.role("link", { name: "Set an Archive folder" })).attrs?.href,
    "/settings/fleet",
  );
  assert(bin.query(Locator.text("The trash is empty")));
  assert.equal(bin.query(button("Empty the trash")), undefined);
});

test(
  "Archive lists a linked worktree with its main checkout and unarchives only the main path",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next } = yield* setup(archives);
      const play = yield* HtmlPlay.make(ArchivePage, archiveProps).pipe(Effect.provide(context));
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
      const { context, next } = yield* setup(archives);
      const play = yield* HtmlPlay.make(ArchivePage, archiveProps).pipe(Effect.provide(context));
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
  "Trash submits the saved checkout id for restore",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next } = yield* setup(trash);
      const play = yield* HtmlPlay.make(TrashPage, trashProps).pipe(Effect.provide(context));
      yield* play.click(button("Restore"));
      assert.match(yield* next, {
        tag: "StartBatch",
        payload: {
          request: {
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                request: { _tag: "Restore", target: { _tag: "Checkout", id: trashed.id } },
              },
            ],
          },
        },
      });
    }),
  ),
);

test(
  "Escape cancels permanent deletion without submitting the checkout",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests } = yield* testDashboard;

      const context = yield* Layer.build(
        Layer.mergeAll(
          Layer.mock(Hub, hub),
          TestHost.layer(),
          LiveFleet.toLayer(() => Stream.make(live(trash))),
          LiveRuns.toLayer(() => Stream.make(noRuns)),
        ),
      );

      const play = yield* HtmlPlay.make(TrashPage, trashProps).pipe(Effect.provide(context));
      yield* play.click(button("Delete permanently"));
      yield* play
        .expect(HtmlLocator.role("dialog", { name: "Permanently delete shop?" }))
        .toHaveCount(1);
      assert(play.root.query(Locator.text("This can't be undone.")));
      yield* pressEscape.pipe(Effect.provide(context));
      assert.equal(yield* Queue.size(requests), 0);
      yield* play.expect(dialog).toBeAbsent();
    }),
  ),
);

test(
  "Empty the trash freezes the selected refs and checkout even when another checkout arrives",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next, write, update } = yield* setup(withRefs);
      const play = yield* HtmlPlay.make(TrashPage, trashProps).pipe(Effect.provide(context));
      yield* play.click(button("Empty the trash"));

      const extra = {
        ...trashed,
        id: TrashId.make("aaaaaaaa-0000-4000-8000-000000000012"),
        originalPath: "/work/other",
      };

      yield* update({ ...withRefs, machines: [{ ...machine, trash: [trashed, extra] }] });
      yield* play.expect(Locator.text(extra.originalPath)).toHaveCount(1);
      assert(play.root.query(Locator.text("3 items will be deleted permanently.")));
      assert(play.root.query(Locator.text("when Git next cleans up")));
      yield* play.click(Locator.inside(dialog, button("Empty the trash")));
      const request = yield* next;
      assert.match(request, {
        tag: "StartBatch",
        payload: {
          request: {
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                request: {
                  _tag: "Purge",
                  target: { _tag: "Stash", path: checkout.path, ref: stash.ref },
                },
              },
              {
                machineId: machine.id,
                request: {
                  _tag: "Purge",
                  target: { _tag: "Branch", path: checkout.path, ref: branch.ref },
                },
              },
              {
                machineId: machine.id,
                request: { _tag: "Purge", target: { _tag: "Checkout", id: trashed.id } },
              },
            ],
          },
        },
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* play.expect(dialog).toBeAbsent();
    }),
  ),
);

test(
  "Empty the trash confirms and submits only the oldest thousand eligible items",
  testEffect(() =>
    Effect.gen(function* () {
      const checkouts = Array.from({ length: maximumBatchRuns + 2 }, (_, i) => ({
        ...trashed,
        id: TrashId.make(crypto.randomUUID()),
        trashedAt: DateTime.makeUnsafe(i),
      }));

      const entries = trashEntries({ ...fleet, machines: [{ ...machine, trash: checkouts }] });
      const [first, ...rest] = entries;
      assert(first);
      const { layer, next } = yield* connectedHub;
      const context = yield* Layer.build(Layer.merge(layer, TestHost.layer()));

      const play = yield* HtmlPlay.make(PurgeDialog, purgeSelection([first, ...rest])).pipe(
        Effect.provide(context),
      );

      assert(play.root.query(Locator.text("oldest 1,000 of 1,002 items")));
      assert(play.root.query(Locator.text("Empty the trash again")));
      yield* play.click(button("Delete 1,000 items"));
      const request = yield* next;
      assert(request.tag === "StartBatch");

      const { request: action } = Schema.decodeUnknownSync(
        Schema.Struct({ request: BatchRequest }),
      )(request.payload);

      assert(action._tag === "Targeted");
      assert.equal(action.runs.length, 1000);
      assert.deepEqual(
        action.runs.map((run) => run.request),
        checkouts
          .slice(0, 1000)
          .map(({ id }) => ({ _tag: "Purge", target: { _tag: "Checkout", id } }) as const),
      );
    }),
  ),
);

test(
  "an offline machine offers no checkout actions or purge",
  testEffect(() =>
    Effect.gen(function* () {
      const offline: Fleet = {
        ...archives,
        machines: [
          { ...machine, trash: [trashed], connection: { _tag: "Offline", lastSeenAt: at } },
        ],
      };

      const { context } = yield* setup(offline);
      const archive = yield* HtmlPlay.make(ArchivePage, archiveProps).pipe(Effect.provide(context));
      assert(archive.root.query(Locator.text("Machine offline")));
      assert.equal(archive.root.query(button("Unarchive")), undefined);
      assert.equal(archive.root.get(button("Move to the trash…")).attrs?.disabled, "");
      const bin = yield* HtmlPlay.make(TrashPage, trashProps).pipe(Effect.provide(context));
      assert(bin.root.query(Locator.text("Machine offline")));
      assert.equal(bin.root.query(button("Empty the trash")), undefined);
      assert.equal(bin.root.query(button("Restore")), undefined);
    }),
  ),
);

test(
  "Trash shows an unconfirmed restore and waits for another click before retrying",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next, write } = yield* setup(trash);
      const play = yield* HtmlPlay.make(TrashPage, trashProps).pipe(Effect.provide(context));
      yield* play.click(button("Restore"));
      const first = yield* next;
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: first.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play.expect(Locator.text("It may have applied your change")).toHaveCount(1);
      yield* play.click(button("Restore"));
      const retry = yield* next;
      assert.deepEqual(retry.payload, first.payload);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: retry.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* play.expect(Locator.text("It may have applied your change")).toBeAbsent();
    }),
  ),
);

test(
  "Empty the trash leaves out an active restore and a queued purge",
  testEffect(() =>
    Effect.gen(function* () {
      const { layer, next } = yield* connectedHub;

      const run: ActionRun = {
        id: RunId.make("aaaaaaaa-0000-4000-8000-000000000031"),
        batchId,
        machineId: machine.id,
        machineName: "studio",
        repositoryKey: repository.key,
        repositoryName: repository.name,
        path: checkout.path,
        request: {
          _tag: "Restore",
          target: { _tag: "Stash", path: checkout.path, ref: stash.ref },
        },
        state: { _tag: "Running", startedAt: at, progress: null },
      };

      const context = yield* Layer.build(
        Layer.mergeAll(
          layer,
          TestHost.layer(),
          LiveFleet.toLayer(() => Stream.make(live(withRefs))),
          LiveRuns.toLayer(() =>
            Stream.make({
              ...noRuns,
              active: [
                run,
                {
                  ...run,
                  id: RunId.make("aaaaaaaa-0000-4000-8000-000000000032"),
                  request: {
                    _tag: "Purge",
                    target: { _tag: "Branch", path: checkout.path, ref: branch.ref },
                  },
                  state: { _tag: "Queued" },
                },
              ],
            }),
          ),
        ),
      );

      const play = yield* HtmlPlay.make(TrashPage, trashProps).pipe(Effect.provide(context));
      yield* play.expect(button("Restore")).toHaveCount(1);

      const row = play.root
        .all(HtmlLocator.role("listitem"))
        .find((item) => Locator.textOf(item).includes(stash.message));

      assert(row);
      assert.contains(Locator.textOf(row), "Restoring…");
      yield* play.click(button("Empty the trash"));
      yield* play.click(Locator.inside(dialog, button("Delete permanently")));
      assert.match(yield* next, {
        tag: "StartBatch",
        payload: {
          request: {
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                request: { _tag: "Purge", target: { _tag: "Checkout", id: trashed.id } },
              },
            ],
          },
        },
      });
    }),
  ),
);
