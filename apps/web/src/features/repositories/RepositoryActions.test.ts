import { Deferred, Effect, Layer, Stream } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, isMatch, test } from "ubqtest";

import { Hub, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { fleet, repository } from "../actions/testActionTargets.ts";
import { CurrentLayout, RepositoryLayoutService } from "../projects/RepositoryLayoutService.ts";
import { RepositoryActions } from "./RepositoryActions.ts";

const props = { fleet, repository };

const group = {
  id: RepositoryGroupId.make("aaaaaaaa-0000-4000-8000-000000000009"),
  name: "Tools",
  repositories: [],
};

const layout = { ...defaultRepositoryLayout, groups: [group] };
const trigger = HtmlLocator.role("button", { name: "Actions for shop" });
const error = new HubRequestUnconfirmed();

function layer(changes: RepositoryLayout[]) {
  return Layer.mergeAll(
    CurrentSession.toLayer(() => Stream.never),
    Layer.mock(Hub, { request: () => Effect.fail(error) }),
    CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
    Layer.mock(RepositoryLayoutService, {
      change: (update) =>
        Effect.sync(() => {
          changes.push(update(layout));
        }),
    }),
  ).pipe(Layer.provideMerge(TestHost.layer()));
}

test("repeat fetches submit a single batch for the chosen repository and dismissal returns focus", () => {
  const story = Story.start(RepositoryActions, props).loaded("layout", layout);
  story
    .send({ _tag: "RequestedFetch" })
    .keepPending(StartBatch)
    .send({ _tag: "RequestedFetch" })
    .expectExact(
      startBatch({ _tag: "Fetch", scope: { _tag: "Repository", repositoryKey: repository.key } }),
    )
    .fail(StartBatch, error);
  assert.equal(story.model.pending, false);
  story.send({ _tag: "Opened", dialog: { _tag: "Pull", ...props } }).send({ _tag: "Closed" });
  assert.equal(story.model.dialog, null);
  assert.match(story.pending[0]?.command.args, { ref: { key: "Repository actions" } });
  story.resolve(HtmlCommand.Focus, { found: true });
});

test(
  "the menu disables cloning to existing machines, reports unconfirmed fetches and preselects the row in a new group",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RepositoryActions, props);
      yield* play.click(trigger);
      assert.equal(
        play.root.get(HtmlLocator.role("button", { name: "Clone to another machine" })).attrs
          ?.disabled,
        "",
      );
      yield* play.click(HtmlLocator.role("button", { name: "Fetch on every machine" }));
      yield* play.expect(Locator.text(error.message)).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "New group…" }));
      yield* play.expect(Locator.text("1 selected")).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
    }).pipe(Effect.provide(layer([]))),
  ),
);

test(
  "the repository menu can move a row to a group or pin it without dragging",
  testEffect(() => {
    const changes: RepositoryLayout[] = [];

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RepositoryActions, props);

      for (const name of ["Tools", "Pin to top"]) {
        yield* play.click(trigger);
        yield* play.click(HtmlLocator.role("button", { name }));
        yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      }

      assert.deepEqual(changes, [
        { ...layout, groups: [{ ...group, repositories: [repository.key] }] },
        { ...layout, pinned: [repository.key] },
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
      const decision = yield* Deferred.make<void, string>();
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

        yield* Deferred.fail(decision, error.message);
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
            Layer.mock(Hub, { request: () => Effect.fail(error) }),
            CurrentLayout.toLayer(() => Stream.make(layout).pipe(Stream.concat(Stream.never))),
            Layer.mock(RepositoryLayoutService, { change: () => Deferred.await(decision) }),
          ).pipe(Layer.provideMerge(TestHost.layer())),
        ),
      );
    }),
  ),
);
