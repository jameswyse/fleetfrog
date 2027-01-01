import { Context, DateTime, Effect, Exit, Layer, Queue, Ref, Schema, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { Hub, LiveFleet, LiveRuns } from "#/rpc/Hub.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import {
  BatchRequest,
  maximumBatchRuns,
  RunId,
  type ActionRun,
} from "@fleetfrog/protocol/domain/activity";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { TrashId, type RecordedTrashedCheckout } from "@fleetfrog/protocol/domain/trash";
import { trashEntries } from "@fleetfrog/protocol/domain/trashEntries";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkout,
  checkoutWith,
  fleet,
  machine,
  mainGit,
  repository,
} from "../actions/testActionTargets.ts";
import {
  batchId,
  button,
  connectedFleet,
  connectedHub,
  live,
  noRuns,
  pressEscape,
} from "../cleanup/testCleanupDialog.ts";
import { itemId, testLibraryHub } from "../library/testLibrary.ts";
import { PurgeDialog, purgeSelection } from "./PurgeDialog.ts";
import { TrashPage } from "./TrashPage.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const at = DateTime.makeUnsafe(0);

const trashed: RecordedTrashedCheckout = {
  id: TrashId.make("aaaaaaaa-0000-4000-8000-000000000011"),
  originalPath: checkout.path,
  identity: checkout.identity,
  directoryName: "shop",
  branch: "main",
  lastCommit: null,
  trashedAt: at,
  firstSeenAt: at,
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

const signInOff = { owner: null, admin: true };
const dialog = HtmlLocator.role("dialog");

const router = Router.memory({ ...routing, url: AppRoute.Trash.href() });

const openTrash = Effect.fnUntraced(function* (
  context: Effect.Success<ReturnType<typeof connectedFleet>>["context"],
) {
  const noOwner = yield* Layer.build(Layer.mock(OwnerClient, {}));

  return yield* playWithToasts((h) => TrashPage(h, { props: signInOff })).pipe(
    Effect.provide(router),
    Effect.provide(Context.merge(context, noOwner)),
  );
});

test(
  "Trash distinguishes a missing snapshot from an empty trash",
  testEffect(() =>
    Effect.gen(function* () {
      const { context } = yield* connectedFleet(fleet);
      const pending = yield* Layer.build(LiveFleet.toLayer(() => Stream.never));
      const waiting = yield* openTrash(Context.merge(context, pending));
      assert(waiting.root.query(Locator.attr("data-loading", "page")));

      const play = yield* openTrash(context);
      yield* play.expect(Locator.text("No deleted checkouts, branches or stashes.")).toHaveCount(1);
      assert.equal(play.root.query(Locator.attr("data-loading", "page")), undefined);
      assert.equal(play.root.query(button("Empty the repos trash")), undefined);
    }),
  ),
);

test(
  "a checkout shows when FleetFrog will delete it, and why it couldn't",
  testEffect(() =>
    Effect.gen(function* () {
      const emptied: Fleet = {
        ...withRefs,
        automation: { ...fleet.automation, emptyTrashDays: 30 },
        machines: [{ ...machine, trash: [trashed] }],
      };

      const failed: ActionRun = {
        id: RunId.make("aaaaaaaa-0000-4000-8000-000000000021"),
        batchId,
        machineId: machine.id,
        machineName: "Studio",
        repositoryKey: null,
        repositoryName: "shop",
        path: trashed.originalPath,
        request: { _tag: "Purge", target: { _tag: "Checkout", id: trashed.id } },
        state: {
          _tag: "Finished",
          startedAt: at,
          finishedAt: at,
          outcome: { _tag: "Failed", message: "A worktree still uses this checkout." },
        },
      };

      const pageWith = Effect.fnUntraced(function* (latest: ReadonlyArray<ActionRun>) {
        const { hub } = yield* testDashboard;

        const context = yield* Layer.build(
          Layer.mergeAll(
            Layer.mock(Hub, hub),
            TestHost.layer(),
            LiveFleet.toLayer(() => Stream.make(live(emptied))),
            LiveRuns.toLayer(() => Stream.make({ ...noRuns, latest })),
          ),
        );

        return yield* openTrash(context);
      });

      const waiting = yield* pageWith([]);
      assert(waiting.root.query(Locator.text("kept until")));

      const stuck = yield* pageWith([failed]);
      assert(stuck.root.query(Locator.text("A worktree still uses this checkout.")));
      assert.equal(stuck.root.query(Locator.text("kept until")), undefined);
    }),
  ),
);

test(
  "Trash submits the saved checkout id for restore",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next } = yield* connectedFleet(trash);
      const play = yield* openTrash(context);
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

      const play = yield* openTrash(context);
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
      const { context, next, write, update } = yield* connectedFleet(withRefs);
      const play = yield* openTrash(context);
      yield* play.click(button("Empty the repos trash"));

      const extra = {
        ...trashed,
        id: TrashId.make("aaaaaaaa-0000-4000-8000-000000000012"),
        originalPath: "/work/other",
      };

      yield* update({ ...withRefs, machines: [{ ...machine, trash: [trashed, extra] }] });
      yield* play.expect(Locator.text(extra.originalPath)).toHaveCount(1);
      assert(
        play.root.query(
          Locator.text("1 checkout, 1 branch and 1 stash will be deleted permanently."),
        ),
      );
      assert(play.root.query(Locator.text("when Git next cleans up")));
      yield* play.click(Locator.inside(dialog, button("Empty the repos trash")));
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
      assert(play.root.query(Locator.text("empty the repos trash again")));
      yield* play.click(button("Delete 1,000 items"));
      const request = yield* next;
      assert(request.tag === "StartBatch");

      const { request: action } = yield* Schema.decodeUnknownEffect(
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
  "an offline machine offers no restore or purge",
  testEffect(() =>
    Effect.gen(function* () {
      const { context } = yield* connectedFleet({
        ...trash,
        machines: [
          { ...machine, trash: [trashed], connection: { _tag: "Offline", lastSeenAt: at } },
        ],
      });

      const bin = yield* openTrash(context);
      assert(bin.root.query(Locator.text("Machine offline")));
      assert.equal(bin.root.query(button("Empty the repos trash")), undefined);
      assert.equal(bin.root.query(button("Restore")), undefined);
    }),
  ),
);

test(
  "a machine whose repositories are off can delete its trash but not restore it",
  testEffect(() =>
    Effect.gen(function* () {
      const { context } = yield* connectedFleet({
        ...trash,
        machines: [
          { ...machine, trash: [trashed], features: { repositories: false, sessions: true } },
        ],
      });

      const bin = yield* openTrash(context);
      yield* bin.expect(button("Delete permanently")).toExist();
      assert(bin.root.query(button("Empty the repos trash")));
      assert.equal(bin.root.query(button("Restore")), undefined);
    }),
  ),
);

test(
  "Trash shows an unconfirmed restore and waits for another click before retrying",
  testEffect(() =>
    Effect.gen(function* () {
      const { context, next, write } = yield* connectedFleet(trash);
      const play = yield* openTrash(context);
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

      const play = yield* openTrash(context);
      yield* play.expect(button("Restore")).toHaveCount(1);

      const row = play.root
        .all(HtmlLocator.role("listitem"))
        .find((item) => Locator.textOf(item).includes(stash.message));

      assert(row);
      assert.contains(Locator.textOf(row), "Restoring…");
      yield* play.click(button("Empty the repos trash"));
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

test(
  "admins see both trashes, other people only their own Library's, and only the repos one with sign-in off",
  testEffect(() =>
    Effect.gen(function* () {
      const library = yield* testLibraryHub();
      yield* Ref.set(library.trashed, [{ item: itemId(1), version: null }]);
      const { context } = yield* connectedFleet(trash);
      const owner = yield* Layer.build(library.ownerLayer);

      for (const { viewer, repos, items } of [
        { viewer: { owner: "tester", admin: true }, repos: 1, items: 1 },
        { viewer: { owner: "tester", admin: false }, repos: 0, items: 1 },
        { viewer: signInOff, repos: 1, items: 0 },
      ]) {
        const play = yield* HtmlPlay.make(TrashPage, viewer).pipe(
          Effect.provide(router),
          Effect.provide(Context.merge(context, owner)),
        );

        yield* TestHost.settle.pipe(Effect.provide(context));
        assert.equal(play.root.all(button("Empty the repos trash")).length, repos);
        assert.equal(play.root.all(button("Restore")).length, repos);

        assert.equal(
          play.root.all(HtmlLocator.role("button", { name: /^Restore .+/ })).length,
          items,
        );
      }
    }),
  ),
);

test(
  "emptying the repos trash leaves the Library's alone, and restoring from the Library leaves the repos one alone",
  testEffect(() =>
    Effect.gen(function* () {
      const library = yield* testLibraryHub();
      const items = [{ item: itemId(1), version: null }];
      yield* Ref.set(library.trashed, items);
      const { context, next, write } = yield* connectedFleet(trash);
      const owner = yield* Layer.build(library.ownerLayer);

      const play = yield* HtmlPlay.make(TrashPage, { owner: "tester", admin: true }).pipe(
        Effect.provide(router),
        Effect.provide(Context.merge(context, owner)),
      );

      yield* TestHost.settle.pipe(Effect.provide(context));
      yield* play.click(button("Empty the repos trash"));
      yield* play.click(Locator.inside(dialog, button("Delete permanently")));
      const request = yield* next;

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.succeed({ batchId }),
      });

      yield* play.expect(dialog).toBeAbsent();
      assert.deepEqual(yield* Ref.get(library.trashed), items);
      yield* play.click(HtmlLocator.role("button", { name: /^Restore .+/ }));
      yield* TestHost.settle.pipe(Effect.provide(context));
      assert.deepEqual(yield* Ref.get(library.trashed), []);
      yield* play.expect(Locator.text("No deleted items or versions.")).toHaveCount(1);
      yield* play.expect(Locator.text(trashed.originalPath)).toHaveCount(1);
    }),
  ),
);

test(
  "permanent deletion warns only for the version used in other folders",
  testEffect(() =>
    Effect.gen(function* () {
      const library = yield* testLibraryHub();

      const targets = [
        { item: itemId(1), version: 1 },
        { item: itemId(1), version: 2, usedByOtherVersions: true },
        { item: itemId(1), version: 3, usedByOtherVersions: false },
      ];

      yield* Ref.set(library.trashed, targets);
      const { context: fleetContext } = yield* connectedFleet(trash);
      const owner = yield* Layer.build(Layer.merge(library.ownerLayer, Reactivity.layer));
      const context = Context.merge(fleetContext, owner);

      const play = yield* HtmlPlay.make(TrashPage, { owner: "tester", admin: false }).pipe(
        Effect.provide(router),
        Effect.provide(context),
      );

      yield* TestHost.settle.pipe(Effect.provide(context));
      const warning = Locator.text("earlier versions of websites or folders");

      for (const version of [1, 2, 3]) {
        yield* play.click(button(`Delete permanently version ${version} of Connector lid`));
        yield* play.expect(dialog).toExist();
        assert.equal(play.root.all(Locator.inside(dialog, warning)).length, version === 2 ? 1 : 0);
        yield* play.click(Locator.inside(dialog, button("Cancel")));
      }

      const refresh = Reactivity.invalidate(["saves"]).pipe(
        Effect.andThen(TestHost.settle),
        Effect.provide(context),
      );

      yield* play.click(button("Delete permanently version 3 of Connector lid"));
      yield* Ref.set(
        library.trashed,
        targets.map((row) => ({ ...row, usedByOtherVersions: true })),
      );
      yield* refresh;
      yield* play.expect(Locator.inside(dialog, warning)).toExist();
      yield* Ref.set(library.trashed, targets.slice(0, 2));
      yield* refresh;
      yield* play.expect(dialog).toBeAbsent();
      yield* Ref.set(library.trashed, targets);
      yield* refresh;
      yield* play.expect(dialog).toBeAbsent();
    }),
  ),
);

test(
  "permanently deleting a folder says which archived items stay",
  testEffect(() =>
    Effect.gen(function* () {
      const library = yield* testLibraryHub();
      const counts = [0, 1, 2];

      yield* Ref.set(
        library.trashed,
        counts.map((archived) => ({
          item: itemId(archived + 1),
          version: null,
          title: `Plans ${archived}`,
          folder: { files: 1, keepTogether: false, archived },
        })),
      );
      const { context: fleetContext } = yield* connectedFleet(trash);
      const owner = yield* Layer.build(Layer.merge(library.ownerLayer, Reactivity.layer));
      const context = Context.merge(fleetContext, owner);

      const play = yield* HtmlPlay.make(TrashPage, { owner: "tester", admin: false }).pipe(
        Effect.provide(router),
        Effect.provide(context),
      );

      yield* TestHost.settle.pipe(Effect.provide(context));

      const shown = (text: string) =>
        play.root.all(Locator.inside(dialog, Locator.text(text))).length;

      for (const archived of counts) {
        yield* play.click(button(`Delete permanently Plans ${archived}`));
        yield* play.expect(dialog).toExist();
        assert.equal(shown("will stay in the Archive"), archived > 0 ? 1 : 0);
        assert.equal(shown("1 archived item in this folder"), archived === 1 ? 1 : 0);
        assert.equal(shown("2 archived items in this folder"), archived === 2 ? 1 : 0);
        yield* play.click(Locator.inside(dialog, button("Cancel")));
      }
    }),
  ),
);

test(
  "a permanent deletion closes when its item was deleted again or holds something new",
  testEffect(() =>
    Effect.gen(function* () {
      const library = yield* testLibraryHub();

      const pump = {
        item: itemId(1),
        version: null,
        folder: { files: 0, keepTogether: false },
      };

      yield* Ref.set(library.trashed, [pump]);
      const { context: fleetContext } = yield* connectedFleet(trash);
      const owner = yield* Layer.build(Layer.merge(library.ownerLayer, Reactivity.layer));
      const context = Context.merge(fleetContext, owner);

      const play = yield* HtmlPlay.make(TrashPage, { owner: "tester", admin: false }).pipe(
        Effect.provide(router),
        Effect.provide(context),
      );

      yield* TestHost.settle.pipe(Effect.provide(context));

      const refresh = Reactivity.invalidate(["saves"]).pipe(
        Effect.andThen(TestHost.settle),
        Effect.provide(context),
      );

      const erase = button("Delete permanently Connector lid");

      for (const changed of [
        { ...pump, trashedAt: "2026-09-02T07:00:00.000Z" },
        { ...pump, folder: { files: 1, keepTogether: false } },
      ]) {
        yield* Ref.set(library.trashed, [pump]);
        yield* refresh;
        yield* play.click(erase);
        assert.equal(play.root.all(dialog).length, 1);
        yield* Ref.set(library.trashed, [changed]);
        yield* refresh;
        assert.equal(play.root.all(dialog).length, 0);
        assert.equal(play.root.all(erase).length, 1);
      }
    }),
  ),
);

test(
  "the Library trash asks before sharing a restored version and otherwise restores it in one click",
  testEffect(() =>
    Effect.gen(function* () {
      const library = yield* testLibraryHub();
      const first = { item: itemId(1), version: 2 };
      const second = { item: itemId(1), version: 3 };

      yield* Ref.set(library.trashed, [first, second]);
      const { context } = yield* connectedFleet(trash);
      const owner = yield* Layer.build(library.ownerLayer);

      const play = yield* HtmlPlay.make(TrashPage, { owner: "tester", admin: true }).pipe(
        Effect.provide(router),
        Effect.provide(Context.merge(context, owner)),
      );

      const settle = TestHost.settle.pipe(Effect.provide(context));

      yield* settle;
      yield* play.click(button("Restore version 2 of Connector lid"));
      yield* settle;
      assert.deepEqual(yield* Ref.get(library.trashed), [second]);
      yield* play.expect(dialog).toBeAbsent();
      yield* Ref.set(library.versionReader, { client: itemId(14), label: "Orchard team" });
      const restore = button("Restore version 3 of Connector lid");
      yield* play.click(restore);
      yield* settle;
      yield* play.expect(Locator.text("Orchard team will gain access to ")).toExist();
      yield* play.click(Locator.inside(dialog, button("Cancel")));
      assert.deepEqual(yield* Ref.get(library.trashed), [second]);
      yield* play.click(restore);
      yield* settle;
      yield* play.click(button("Restore and share"));
      yield* settle;
      assert.deepEqual(yield* Ref.get(library.trashed), []);
      assert.deepEqual(library.edits, ["Restore", "Restore"]);
      yield* play.expect(restore).toBeAbsent();
    }),
  ),
);

test(
  "an admin who can't reach the fleet still gets their Library's trash",
  testEffect(() =>
    Effect.gen(function* () {
      const library = yield* testLibraryHub();
      yield* Ref.set(library.trashed, [{ item: itemId(1), version: null }]);
      const { hub } = yield* testDashboard;

      const context = yield* Layer.build(
        Layer.mergeAll(
          Layer.mock(Hub, hub),
          TestHost.layer(),
          LiveFleet.toLayer(() => Stream.make({ status: "Reconnecting", snapshot: null })),
          LiveRuns.toLayer(() => Stream.make(noRuns)),
          library.ownerLayer,
        ),
      );

      const play = yield* HtmlPlay.make(TrashPage, { owner: "tester", admin: true }).pipe(
        Effect.provide(router),
        Effect.provide(context),
      );

      yield* TestHost.settle.pipe(Effect.provide(context));
      yield* play.expect(Locator.text("Can't reach the hub")).toHaveCount(1);
      yield* play.click(HtmlLocator.role("button", { name: /^Restore .+/ }));
      yield* TestHost.settle.pipe(Effect.provide(context));
      assert.deepEqual(yield* Ref.get(library.trashed), []);
    }),
  ),
);
