import { Deferred, Effect, Exit, Layer, Queue, Scope, Stream } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, isMatch, test } from "ubqtest";

import { Hub, HubRequestUnconfirmed, WriteRejected } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { noticeSaying, playWithToasts } from "#/ui/testToasts.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { checkoutWith, fleet, machine, mainGit, repository } from "../actions/testActionTargets.ts";
import { RepositoryActionMenu } from "./RepositoryActionMenu.ts";
import { RepositoryActions } from "./RepositoryActions.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";

const props = { fleet, repository };

const group = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000009"),
  name: "Tools",
  repositories: [],
};

const layout = { ...defaultRepositoryLayout, groups: [group] };
const trigger = HtmlLocator.role("button", { name: "Actions for shop" });
const error = new HubRequestUnconfirmed();

function layer(changes: RepositoryLayout[], hub?: Pick<Hub["Service"], "request" | "write">) {
  return Layer.mergeAll(
    CurrentSession.toLayer(() => Stream.never),
    Layer.mock(Hub, hub ?? {}),
    CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
    Layer.mock(RepositoryLayoutService, {
      change: (update) =>
        Effect.sync(() => {
          const updated = update(layout);
          assert(!(updated instanceof WriteRejected));
          changes.push(updated);
        }),
    }),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

test("repeat fetches submit a single batch for the chosen repository and dismissal returns focus", () => {
  const story = Story.start(RepositoryActionMenu, { ...props, active: false }).loaded(
    "layout",
    layout,
  );

  story
    .send({ _tag: "RequestedFetch" })
    .keepPending(StartBatch)
    .send({ _tag: "RequestedFetch" })
    .expectExact(
      startBatch({ _tag: "Fetch", scope: { _tag: "Repository", repositoryKey: repository.key } }),
    )
    .fail(StartBatch, error);
  assert.equal(story.model.pending, false);
  story.props({ ...props, active: true }).props({ ...props, active: false });
  assert.match(story.pending[0]?.command.args, { ref: { key: "Repository actions" } });
  story.resolve(HtmlCommand.Focus, { found: true });
});

test(
  "the menu disables cloning to existing machines, reports unconfirmed fetches and preselects the row in a new group",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, connection } = yield* testDashboard;

      const play = yield* HtmlPlay.make(RepositoryActions, props).pipe(
        Effect.provide(layer([], hub)),
      );

      yield* play.click(trigger);
      assert.equal(
        play.root.get(HtmlLocator.role("button", { name: "Clone to another machine" })).attrs
          ?.disabled,
        "",
      );
      yield* play.click(HtmlLocator.role("button", { name: "Fetch on every machine" }));
      yield* Queue.take(requests);
      yield* Scope.close(connection, Exit.void);
      yield* play.expect(Locator.text(error.message)).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "New group…" }));
      yield* play.expect(Locator.text("1 selected")).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      yield* play.expect(trigger).toBeFocused();
    }),
  ),
);

test(
  "the repository menu can move a row to a group, pin it or hide it without dragging",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RepositoryActions, props);

      for (const name of ["Tools", "Pin to top", "Hide"]) {
        yield* play.click(trigger);
        yield* play.click(HtmlLocator.role("button", { name }));
        yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      }

      assert.deepEqual(changes, [
        { ...layout, groups: [{ ...group, repositories: [repository.key] }] },
        { ...layout, pinned: [repository.key] },
        { ...layout, hidden: [repository.key] },
      ]);
    }).pipe(Effect.provide(layer(changes)));
  }),
);

test(
  "opening the repository menu keeps focus on the trigger for a second activation",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RepositoryActions, props);
      yield* play.click(trigger);
      const { host } = yield* TestHost.TestHost;
      assert(
        host.mounts().some(({ mount }) => isMatch(mount.args, { open: true, initialFocus: false })),
      );
      yield* play.click(trigger);
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
    }).pipe(Effect.provide(layer([]))),
  ),
);

test(
  "the menu waits for a group move before allowing another write and displays its failure",
  testEffect(() =>
    Effect.gen(function* () {
      const decision = yield* Deferred.make<void, HubRequestUnconfirmed>();
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(RepositoryActions, props);
        yield* play.click(trigger);
        const tools = HtmlLocator.role("button", { name: "Tools" });
        yield* play.click(tools);

        const cloneDisabled = play.root.get(
          HtmlLocator.role("button", { name: "Clone to another machine" }),
        ).attrs?.disabled;

        const disabled = [
          tools,
          HtmlLocator.role("button", { name: "Fetch on every machine" }),
          HtmlLocator.role("button", { name: "Pin to top" }),
        ].map((item) => {
          const attrs = play.root.get(item).attrs;

          return [attrs?.disabled, attrs?.["aria-disabled"]];
        });

        yield* Deferred.fail(decision, error);
        assert.equal(cloneDisabled, "");
        assert.deepEqual(
          disabled,
          Array.from({ length: 3 }, () => [undefined, "true"]),
        );
        yield* play.expect(Locator.text(error.message)).toExist();
        assert.equal(play.root.get(tools).attrs?.["aria-disabled"], undefined);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            CurrentSession.toLayer(() => Stream.never),
            Layer.mock(Hub, {}),
            CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
            Layer.mock(RepositoryLayoutService, { change: () => Deferred.await(decision) }),
          ).pipe(Layer.provideMerge(TestHost.layer())),
        ),
      );
    }),
  ),
);

test(
  "a repository pull includes a second checkout scanned while confirmation is open",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const git = {
        ...mainGit,
        head: {
          _tag: "Branch",
          name: "main",
          upstream: { name: "origin/main", ahead: 0, behind: 1, gone: false },
        },
      } as const;

      const targets = ["/work/shop", "/src/shop"].map((path) => ({
        machineId: machine.id,
        checkout: checkoutWith(git, path),
      }));

      const scan = (count: number) => {
        const row = { ...repository, checkouts: targets.slice(0, count) };

        return { repository: row, fleet: { ...fleet, repositories: [row] } };
      };

      const play = yield* HtmlPlay.make(RepositoryActions, scan(1)).pipe(
        Effect.provide(layer([], hub)),
      );

      yield* play.click(trigger);
      yield* play.click(HtmlLocator.role("button", { name: "Pull on every machine" }));
      yield* play.expect(Locator.text("Pull 1 checkout on 1 machine?")).toExist();
      play.root.setProps(scan(2));
      yield* play.expect(Locator.text("Pull 2 checkouts on 1 machine?")).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Pull 2 checkouts" }));
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      assert.deepEqual(sent.payload, {
        request: {
          _tag: "Pull",
          targets: [
            { machineId: machine.id, repositoryKey: repository.key, path: "/work/shop" },
            { machineId: machine.id, repositoryKey: repository.key, path: "/src/shop" },
          ],
          scope: { _tag: "Repository", repositoryKey: repository.key },
        },
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed({ batchId: BatchId.make("aaaaaaaa-0000-4000-8000-000000000077") }),
      });
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
    }),
  ),
);

test(
  "a machine that joins while Clone is open gets a suggested destination in the batch",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;

      const mini = {
        ...machine,
        id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000000"),
        customName: "mini",
      };

      const laptop = {
        ...machine,
        id: MachineId.make("cccccccc-0000-4000-8000-000000000000"),
        customName: "laptop",
      };

      const play = yield* HtmlPlay.make(RepositoryActions, {
        repository,
        fleet: { ...fleet, machines: [machine, mini] },
      }).pipe(Effect.provide(layer([], hub)));

      yield* play.click(trigger);
      yield* play.click(HtmlLocator.role("button", { name: "Clone to another machine" }));
      yield* play.expect(HtmlLocator.role("checkbox", { name: "mini" })).toExist();
      play.root.setProps({ repository, fleet: { ...fleet, machines: [machine, mini, laptop] } });
      yield* play.click(HtmlLocator.role("checkbox", { name: "laptop" }));
      yield* play.click(HtmlLocator.role("button", { name: "Clone" }));
      const sent = yield* Queue.take(requests);
      assert.equal(sent.tag, "StartBatch");
      assert.deepEqual(sent.payload, {
        request: {
          _tag: "Clone",
          repositoryKey: repository.key,
          targets: [{ machineId: laptop.id, destination: "/work/shop" }],
        },
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: sent.id,
        exit: Exit.succeed({ batchId: BatchId.make("aaaaaaaa-0000-4000-8000-000000000077") }),
      });
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
    }),
  ),
);

for (const [action, title] of [
  ["Fetch on every machine", "Couldn't confirm the request to fetch"],
  ["Pin to top", "Couldn't confirm the request to pin shop"],
  ["Tools", "Couldn't confirm the request to move shop"],
] as const) {
  test(
    `"${action}" failing is reported to someone who has closed the menu`,
    testEffect(() =>
      Effect.gen(function* () {
        const decision = yield* Deferred.make<never, HubRequestUnconfirmed>();
        const answer = () => Deferred.await(decision);

        const play = yield* playWithToasts((h) => RepositoryActions(h, { props })).pipe(
          Effect.provide(
            Layer.mergeAll(
              CurrentSession.toLayer(() => Stream.never),
              Layer.mock(Hub, { startBatch: answer }),
              CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
              Layer.mock(RepositoryLayoutService, { change: answer }),
            ).pipe(Layer.provideMerge(TestHost.layer())),
          ),
        );

        yield* play.click(trigger);
        yield* play.click(HtmlLocator.role("button", { name: action }));
        yield* play.click(trigger);
        yield* Deferred.fail(decision, error);
        yield* play.expect(noticeSaying(title)).toExist();
        assert(play.root.query(noticeSaying(title)));
      }),
    ),
  );
}
