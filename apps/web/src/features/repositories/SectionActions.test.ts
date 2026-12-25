import { Deferred, Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, isMatch, test } from "ubqtest";

import { Hub, HubRequestFailed, WriteRejected } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { noticeSaying, playWithToasts } from "#/ui/testToasts.ts";
import { NothingToRun } from "@fleetfrog/protocol/dashboard/rpcs";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  checkoutWith,
  fleet as studioFleet,
  machine,
  mainGit,
} from "../actions/testActionTargets.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";
import { SectionActions } from "./SectionActions.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryMachine } from "./repositoryFleet.ts";

const behindGit = {
  ...mainGit,
  head: {
    _tag: "Branch",
    name: "main",
    upstream: { name: "origin/main", ahead: 0, behind: 1, gone: false },
  },
} as const;

const mini: RepositoryMachine = {
  ...machine,
  id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
  customName: "mini",
};

function repositoryAt(
  name: string,
  git: typeof mainGit,
  checkouts: ReadonlyArray<{
    readonly machineId: MachineId;
    readonly path: string;
    readonly worktree?: Checkout["worktree"];
  }>,
): Repository {
  const identity = { _tag: "Remote" as const, host: "github.com", path: `acme/${name}` };

  return {
    key: RepositoryKey.make(`remote:github.com/acme/${name}`),
    identity,
    name,
    label: name,
    checkouts: checkouts.map(({ machineId, path, worktree }) => ({
      machineId,
      checkout: {
        ...checkoutWith(git, path, worktree),
        identity,
        directoryName: name,
        originUrl: `https://github.com/acme/${name}.git`,
      },
    })),
  };
}

const shop = repositoryAt("shop", mainGit, [{ machineId: machine.id, path: "/work/shop" }]);
const docs = repositoryAt("docs", mainGit, [{ machineId: machine.id, path: "/work/docs" }]);

const pullShop = repositoryAt("shop", behindGit, [
  { machineId: machine.id, path: "/work/shop" },
  {
    machineId: machine.id,
    path: "/src/shop",
    worktree: { _tag: "Linked", mainPath: "/work/shop" },
  },
]);

const pullShopOnce = { ...pullShop, checkouts: pullShop.checkouts.slice(0, 1) };

const otherGroup = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000008"),
  name: "Other",
  repositories: [],
};

const group = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000009"),
  name: "Tools",
  repositories: [shop.key],
};

const layout = { ...defaultRepositoryLayout, groups: [otherGroup, group] };
const fleet = { ...studioFleet, repositories: [shop] };

const props = {
  fleet,
  managing: false,
  group,
  title: "Tools",
  repositories: [shop],
  live: true,
  layout,
};

function layer(
  changes: RepositoryLayout[],
  options: {
    readonly layout?: RepositoryLayout;
    readonly hub?: Partial<Hub["Service"]>;
    readonly change?: RepositoryLayoutService["Service"]["change"];
  } = {},
) {
  const base = options.layout ?? layout;

  return Layer.mergeAll(
    Layer.mock(Hub, options.hub ?? {}),
    Layer.mock(RepositoryLayoutService, {
      change:
        options.change ??
        ((update) =>
          Effect.gen(function* () {
            const updated = update(base);

            if (updated instanceof WriteRejected) {
              return yield* updated;
            }

            changes.push(updated);

            return undefined;
          })),
    }),
    CurrentLayout.toLayer(() => Stream.make(base).pipe(Stream.concat(Stream.never))),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

test(
  "the section menu keeps focus on its trigger and requests deletion of its group",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(SectionActions, props);
      const trigger = HtmlLocator.role("button", { name: "Actions for Tools" });

      yield* play.click(trigger);
      const { host } = yield* TestHost.TestHost;
      assert(
        host.mounts().some(({ mount }) => isMatch(mount.args, { open: true, initialFocus: false })),
      );
      yield* play.expect(trigger).toBeFocused();

      for (const name of [
        "Fetch 1 repository",
        "Pull 1 repository…",
        "Clone to a machine…",
        "Edit group…",
        "Move up",
        "Move down",
        "Delete group…",
      ]) {
        yield* play.expect(HtmlLocator.role("button", { name })).toExist();
      }

      yield* play.click(HtmlLocator.role("button", { name: "Delete group…" }));
      assert.deepEqual(play.root.emitted, [
        { _tag: "OpenedGroup", dialog: { action: "Delete", group } },
      ]);

      yield* play.click(trigger);
      yield* play.click(trigger);
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
    }).pipe(Effect.provide(layer([]))),
  ),
);

test(
  "a fetch submits the section scope once, shows the supplied error and closes on success",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(SectionActions, props).pipe(
        Effect.provide(layer([], { hub })),
      );

      const trigger = HtmlLocator.role("button", { name: "Actions for Tools" });
      const fetch = HtmlLocator.role("button", { name: "Fetch 1 repository" });
      const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000077");

      yield* play.click(trigger);
      yield* play.click(fetch);
      const starting = HtmlLocator.role("button", { name: "Starting…" });
      yield* play.expect(starting).toExist();
      assert.equal(play.root.get(starting).attrs?.["aria-disabled"], "true");

      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      assert.deepEqual(sent.payload, {
        request: {
          _tag: "Fetch",
          scope: { _tag: "Repositories", groupName: "Tools", repositoryKeys: [shop.key] },
        },
      });

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.fail(new NothingToRun({})),
      });
      yield* play
        .expect(
          Locator.text("There's nothing to run. The checkouts may have moved since the last scan."),
        )
        .toExist();
      yield* play.expect(fetch).toExist();

      yield* play.click(fetch);
      const retry = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: retry.id,
        exit: Exit.succeed({ batchId }),
      });
      yield* play.expect(fetch).toBeAbsent();
      yield* play.expect(trigger).toBeFocused();
    }),
  ),
);

test(
  "the section menu moves a group up and down and keeps the menu open",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(SectionActions, props);
      const trigger = HtmlLocator.role("button", { name: "Actions for Tools" });
      const up = HtmlLocator.role("button", { name: "Move up" });
      const down = HtmlLocator.role("button", { name: "Move down" });

      yield* play.click(trigger);
      yield* play.expect(up).toBeDisabled(false);
      yield* play.expect(down).toBeDisabled();

      yield* play.click(up);
      yield* play.expect(trigger).toBeFocused();
      assert.deepEqual(changes, [{ ...layout, groups: [group, otherGroup] }]);
      yield* play.expect(up).toExist();

      play.root.setProps({ ...props, layout: changes[0] ?? layout });
      yield* TestHost.settle;
      yield* play.expect(down).toBeDisabled(false);
      yield* play.expect(up).toBeDisabled();

      yield* play.click(down);
      assert.deepEqual(changes, [{ ...layout, groups: [group, otherGroup] }, layout]);
    }).pipe(Effect.provide(layer(changes)));
  }),
);

test(
  "a failed group move shows the supplied error and clears it on the next move",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];
    let attempts = 0;

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(SectionActions, props);
      const trigger = HtmlLocator.role("button", { name: "Actions for Tools" });
      const up = HtmlLocator.role("button", { name: "Move up" });

      yield* play.click(trigger);
      yield* play.click(up);
      yield* play.expect(Locator.text("Check your connection")).toExist();
      yield* play.expect(up).toBeDisabled(false);
      assert.deepEqual(changes, []);

      yield* play.click(up);
      yield* play.expect(Locator.text("Check your connection")).toBeAbsent();
      assert.deepEqual(changes, [{ ...layout, groups: [group, otherGroup] }]);
    }).pipe(
      Effect.provide(
        layer(changes, {
          change: (update) =>
            Effect.gen(function* () {
              if (attempts === 0) {
                attempts = 1;

                return yield* new HubRequestFailed({ message: "Check your connection" });
              }

              const updated = update(layout);

              if (updated instanceof WriteRejected) {
                return yield* updated;
              }

              changes.push(updated);

              return undefined;
            }),
        }),
      ),
    );
  }),
);

test(
  "a pull keeps the chosen repositories while passing the latest fleet",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;
      const initialGroup = { ...group, repositories: [pullShopOnce.key] };
      const initialLayout = { ...defaultRepositoryLayout, groups: [otherGroup, initialGroup] };

      const initialProps = {
        ...props,
        fleet: { ...studioFleet, repositories: [pullShopOnce] },
        group: initialGroup,
        repositories: [pullShopOnce],
        layout: initialLayout,
      };

      const play = yield* HtmlPlay.make(SectionActions, initialProps).pipe(
        Effect.provide(layer([], { hub, layout: initialLayout })),
      );

      const trigger = HtmlLocator.role("button", { name: "Actions for Tools" });

      yield* play.click(trigger);
      yield* play.click(HtmlLocator.role("button", { name: "Pull 1 repository…" }));
      yield* play.expect(Locator.text("Pull 1 checkout on 1 machine?")).toExist();

      const updatedGroup = { ...group, repositories: [pullShop.key, docs.key] };

      play.root.setProps({
        ...initialProps,
        fleet: { ...studioFleet, repositories: [pullShop, docs] },
        group: updatedGroup,
        repositories: [pullShop, docs],
        layout: { ...defaultRepositoryLayout, groups: [otherGroup, updatedGroup] },
      });
      yield* play.expect(Locator.text("Pull 2 checkouts on 1 machine?")).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Pull 2 checkouts" }));

      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      assert.deepEqual(sent.payload, {
        request: {
          _tag: "Pull",
          targets: [
            { machineId: machine.id, repositoryKey: pullShop.key, path: "/work/shop" },
            { machineId: machine.id, repositoryKey: pullShop.key, path: "/src/shop" },
          ],
          scope: { _tag: "Repositories", groupName: "Tools", repositoryKeys: [pullShop.key] },
        },
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed({ batchId: BatchId.make("aaaaaaaa-0000-4000-8000-000000000078") }),
      });
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      yield* play.expect(trigger).toBeFocused();
    }),
  ),
);

test(
  "clone keeps the chosen repositories while passing the latest fleet and repositories",
  testEffect(() =>
    Effect.gen(function* () {
      const onStudio = repositoryAt("shop", mainGit, [
        { machineId: machine.id, path: "/work/shop" },
      ]);

      const onBoth = repositoryAt("shop", mainGit, [
        { machineId: machine.id, path: "/work/shop" },
        { machineId: mini.id, path: "/work/shop" },
      ]);

      const initialGroup = { ...group, repositories: [onStudio.key] };
      const initialLayout = { ...defaultRepositoryLayout, groups: [otherGroup, initialGroup] };

      const play = yield* HtmlPlay.make(SectionActions, {
        ...props,
        fleet: { ...studioFleet, machines: [machine, mini], repositories: [onStudio] },
        group: initialGroup,
        repositories: [onStudio],
        layout: initialLayout,
      }).pipe(Effect.provide(layer([], { layout: initialLayout })));

      const trigger = HtmlLocator.role("button", { name: "Actions for Tools" });

      yield* play.click(trigger);
      yield* play.click(HtmlLocator.role("button", { name: "Clone to a machine…" }));
      yield* play
        .expect(HtmlLocator.role("dialog", { name: "Clone Tools to a machine" }))
        .toExist();
      assert.equal(
        HtmlLocator.checked(play.root.get(HtmlLocator.role("radio", { name: /mini/ }))),
        true,
      );
      assert(play.root.query(Locator.text("1 missing")));
      assert(play.root.query(Locator.text("Has all of them")));

      const updatedGroup = { ...group, repositories: [onBoth.key, docs.key] };

      play.root.setProps({
        ...props,
        fleet: { ...studioFleet, machines: [machine, mini], repositories: [onBoth, docs] },
        group: updatedGroup,
        repositories: [onBoth, docs],
        layout: { ...defaultRepositoryLayout, groups: [otherGroup, updatedGroup] },
      });
      yield* play
        .expect(Locator.text("Every paired machine already has these repositories."))
        .toExist();
      yield* play.click(Locator.text("Close", { exact: true }));
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      yield* play.expect(trigger).toBeFocused();
    }),
  ),
);

test(
  "an empty group offers only its group actions",
  testEffect(() =>
    Effect.gen(function* () {
      const emptyGroup = { ...group, repositories: [] };

      const play = yield* HtmlPlay.make(SectionActions, {
        ...props,
        fleet: { ...fleet, repositories: [] },
        group: emptyGroup,
        repositories: [],
        layout: { ...defaultRepositoryLayout, groups: [otherGroup, emptyGroup] },
      }).pipe(Effect.provide(layer([])));

      yield* play.click(HtmlLocator.role("button", { name: "Actions for Tools" }));

      assert.equal(
        play.root.query(HtmlLocator.role("button", { name: /^(Fetch|Pull|Clone)/ })),
        undefined,
      );

      for (const name of ["Edit group…", "Move up", "Move down", "Delete group…"]) {
        yield* play.expect(HtmlLocator.role("button", { name })).toExist();
      }
    }),
  ),
);

test(
  "a membership update keeps keyboard focus on the same menu action",
  testEffect(() =>
    Effect.gen(function* () {
      const empty = { ...group, repositories: [] };

      const play = yield* HtmlPlay.make(SectionActions, {
        ...props,
        group: empty,
        layout: { ...layout, groups: [otherGroup, empty] },
        repositories: [],
      });

      yield* play.click(HtmlLocator.role("button", { name: "Actions for Tools" }));
      const edit = HtmlLocator.role("button", { name: "Edit group…" });
      yield* play.focus(edit);
      play.root.setProps(props);
      yield* TestHost.settle;
      yield* play.expect(edit).toBeFocused();
      assert.equal(play.root.emitted.length, 0);
    }).pipe(Effect.provide(layer([]))),
  ),
);

for (const [action, title] of [
  ["Fetch 1 repository", "Couldn't fetch"],
  ["Move up", "Couldn't move Tools"],
] as const) {
  test(
    `"${action}" failing is reported to someone who has closed the menu`,
    testEffect(() =>
      Effect.gen(function* () {
        const decision = yield* Deferred.make<never, HubRequestFailed>();
        const answer = () => Deferred.await(decision);
        const trigger = HtmlLocator.role("button", { name: "Actions for Tools" });

        const play = yield* playWithToasts((h) => SectionActions(h, { props })).pipe(
          Effect.provide(layer([], { hub: { startBatch: answer }, change: answer })),
        );

        yield* play.click(trigger);
        yield* play.click(HtmlLocator.role("button", { name: action }));
        yield* play.click(trigger);
        yield* Deferred.fail(decision, new HubRequestFailed({ message: "Check your connection" }));
        yield* play.expect(noticeSaying(title)).toExist();
        assert(play.root.query(noticeSaying(title)));
      }),
    ),
  );
}
