import { Effect, Layer, Stream } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";
import { defaultRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet } from "../actions/testActionTargets.ts";
import { revealSearch } from "../overview/revealSearch.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";
import { RepositoryToolbar } from "./RepositoryToolbar.ts";

const props = {
  admin: true,
  columns: defaultGridColumns,
  fleet,
  layout: defaultRepositoryLayout,
  query: "shop",
  filter: "all" as const,
  live: true,
  archived: 0,
  covered: false,
};

const search = Locator.attr("aria-label", "Search repositories");

test("slash focuses and selects the search outside editable fields and dialogs", () => {
  const scene = HtmlScene.start(RepositoryToolbar, props);
  scene.expectMount(revealSearch({}));
  scene.props({ ...props, covered: true });
  assert.throws(() => scene.fireDocument("keydown", { key: "/" }), /nothing listens/);
  scene.props(props);
  scene.fireDocument("keydown", { key: "/", editable: true }).expectIgnored();
  scene.fireDocument("keydown", { key: "/", modal: true }).expectIgnored();
  scene.fireDocument("keydown", { key: "/" }).expectDefaultPrevented();
  assert.equal(scene.pending.length, 2);
  scene.resolve(HtmlCommand.Focus, { found: true }).resolve(HtmlCommand.Select, { found: true });
});

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

test("only signed-in people can switch grid cells between Git and sessions", () => {
  const scene = HtmlScene.start(RepositoryToolbar, props);
  scene.expectMount(revealSearch({}));
  assert.equal(scene.query(button("Sessions")), undefined);
  scene.props({ ...props, sessions: false });
  scene.click(button("Sessions")).emitted({
    _tag: "Applied",
    sessions: true,
    columns: props.columns,
  });
  scene.props({ ...props, sessions: true });
  scene.click(button("Git")).emitted({
    _tag: "Applied",
    sessions: false,
    columns: props.columns,
  });
});

test(
  "typing, clearing and choosing a state report the new route values and show matching counts",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(RepositoryToolbar, props);
      assert.equal(HtmlLocator.value(play.root.get(search)), "shop");
      yield* play.expect(button(/^All1/)).toHaveAttribute("aria-pressed", "true");
      yield* play.type(search, "missing");
      play.root.setProps({ ...props, query: "missing" });
      yield* TestHost.settle;
      yield* play.expect(button(/^All0/)).toExist();
      yield* play.click(button(/^Has changes/));
      yield* play.click(button("Clear the search"));
      yield* play.expect(search).toBeFocused();

      play.root.setProps({ ...props, query: "", filter: "changes" });
      yield* TestHost.settle;
      yield* play.click(button("Remove filter: Has changes, state"));
      assert.deepEqual(play.root.emitted, [
        { _tag: "Searched", query: "missing" },
        { _tag: "Filtered", filter: "changes" },
        { _tag: "Searched", query: "" },
        { _tag: "Filtered", filter: "all" },
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          CurrentSession.toLayer(() => Stream.never),
          CurrentLayout.toLayer(() => Stream.never),
          Layer.mock(RepositoryLayoutService, {}),
          Layer.mock(Hub, {}),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
    ),
  ),
);
