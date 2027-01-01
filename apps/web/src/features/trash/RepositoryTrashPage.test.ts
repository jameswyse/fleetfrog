import { DateTime, Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { keepTextMenu } from "#/ui/keepTextMenu.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkout,
  checkoutWith,
  fleet,
  machine,
  mainGit,
  repository,
} from "../actions/testActionTargets.ts";
import { button, connectedFleet, live, noRuns } from "../cleanup/testCleanupDialog.ts";
import { actionButtons } from "../library/browse/mounts.ts";
import { menuAction, openRowMenu, pickRowAction } from "../repositories/shelf/testShelf.ts";
import { RepositoryTrashPage } from "./RepositoryTrashPage.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const at = DateTime.makeUnsafe(0);
const props = { route: AppRoute.RepositoryTrash() };
const dialog = HtmlLocator.role("dialog");

const trashed = {
  id: TrashId.make("aaaaaaaa-0000-4000-8000-000000000011"),
  originalPath: "/work/tide-clock",
  identity: { _tag: "Remote", host: "github.com", path: "acme/tide-clock" },
  directoryName: "tide-clock",
  branch: "fix-invoice",
  lastCommit: { sha: "abcdef123", subject: "Update totals", committedAt: at },
  trashedAt: at,
  firstSeenAt: at,
  sizeBytes: 4096,
  worktrees: [],
} as const;

const withTrash: Fleet = {
  ...fleet,
  machines: [{ ...machine, trash: [trashed] }],
  repositories: [
    {
      ...repository,
      checkouts: [
        {
          machineId: machine.id,
          checkout: checkoutWith({
            ...mainGit,
            deletedBranches: {
              items: [
                {
                  name: "topic",
                  sha: "123456789",
                  ref: "refs/fleetfrog/deleted/1/topic",
                  subject: "Change theme",
                  deletedAt: DateTime.makeUnsafe(1),
                },
              ],
              total: 1,
            },
            droppedStashes: {
              items: [
                {
                  ref: "refs/fleetfrog/stashes/2/0",
                  message: "Unsaved changes",
                  sha: "987654321",
                  droppedAt: DateTime.makeUnsafe(2),
                },
              ],
              total: 1,
            },
          }),
        },
      ],
    },
  ],
};

const openTrash = Effect.fnUntraced(function* (initial: Fleet) {
  const connected = yield* connectedFleet(initial);

  const play = yield* HtmlPlay.make(RepositoryTrashPage, props).pipe(
    Effect.provide(
      Layer.merge(
        Layer.succeedContext(connected.context),
        Router.memory({ ...routing, url: AppRoute.RepositoryTrash.href() }),
      ),
    ),
  );

  const pick = (row: string, action: string) =>
    pickRowAction(play, row, action).pipe(Effect.provide(connected.context));

  return { ...connected, play, pick };
});

test("Trash lists checkouts, branches and stashes, and search and filters narrow them", () => {
  const trash = HtmlScene.start(RepositoryTrashPage, props)
    .loaded("hub", live(withTrash))
    .loaded("runs", noRuns)
    .expectMount(keepTextMenu({}))
    .expectMount(actionButtons({}));

  const rows = () =>
    trash
      .all(HtmlLocator.role("button", { name: /^Actions for/ }))
      .map((row) => row.attrs?.["aria-label"]);

  const empty = button("Empty Trash");

  assert.deepEqual(rows(), [
    "Actions for Unsaved changes on studio",
    "Actions for topic on studio",
    "Actions for tide-clock on studio",
  ]);
  assert(trash.query(empty));
  assert(trash.query(Locator.text(`${repository.label} · 1234567 Change theme`)));
  trash.props({ route: AppRoute.RepositoryTrash({ search: { kind: "branch" } }) });
  assert.deepEqual(rows(), ["Actions for topic on studio"]);
  assert(!trash.query(empty));

  for (const q of ["work tide", "fix-invoice", "update totals"]) {
    trash.props({ route: AppRoute.RepositoryTrash({ search: { q } }) });
    assert.deepEqual(rows(), ["Actions for tide-clock on studio"]);
  }

  assert(!trash.query(empty));
});

test(
  "Restore sends only the chosen item",
  testEffect(() =>
    Effect.gen(function* () {
      const { next, pick } = yield* openTrash(withTrash);

      yield* pick("topic on studio", "Restore");
      assert.match(yield* next, {
        tag: "StartBatch",
        payload: {
          request: {
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                request: {
                  _tag: "Restore",
                  target: {
                    _tag: "Branch",
                    path: checkout.path,
                    ref: "refs/fleetfrog/deleted/1/topic",
                  },
                },
              },
            ],
          },
        },
      });
    }),
  ),
);

test(
  "Delete permanently asks first and deletes only the chosen item",
  testEffect(() =>
    Effect.gen(function* () {
      const { next, pick, play } = yield* openTrash(withTrash);

      yield* pick("tide-clock on studio", "Delete permanently");
      yield* play
        .expect(HtmlLocator.role("dialog", { name: "Permanently delete tide-clock?" }))
        .toExist();
      yield* play.expect(Locator.text("This can't be undone.")).toExist();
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
  "Empty Trash names what it deletes and what stays on each offline machine, even with the same name",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openTrash({
        ...withTrash,
        machines: [
          { ...machine, trash: [trashed] },
          ...["aaaaaaaa-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000002"].map(
            (id) => ({
              ...machine,
              id: MachineId.make(id),
              customName: "Barn",
              connection: { _tag: "Offline" as const, lastSeenAt: at },
              trash: [trashed],
            }),
          ),
        ],
      });

      yield* play.click(button("Empty Trash"));
      assert(
        play.root.query(
          Locator.text("1 checkout, 1 branch and 1 stash will be deleted permanently."),
        ),
      );
      assert.equal(
        play.root.all(Locator.text("1 item on Barn will stay in the Trash. Machine offline."))
          .length,
        2,
      );
    }),
  ),
);

test(
  "an offline machine's items can't be restored or deleted",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openTrash({
        ...withTrash,
        repositories: [],
        machines: [
          { ...machine, trash: [trashed], connection: { _tag: "Offline", lastSeenAt: at } },
        ],
      });

      yield* play.expect(Locator.text("Machine offline")).toExist();
      yield* play.expect(button("Empty Trash")).toBeAbsent();
      yield* openRowMenu(play, "tide-clock on studio");

      for (const name of ["Restore", "Delete permanently"]) {
        assert.equal(play.root.get(menuAction(name)).attrs?.["aria-disabled"], "true");
      }
    }),
  ),
);
