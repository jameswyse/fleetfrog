import { Effect, Schema } from "effect";
import { Component } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test, isMatch } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { Menu } from "./Menu.ts";

const triggerRef = Html.ref("Picker", "button");

const Picker = Html.component({
  name: "Picker",
  props: Schema.Struct({ initialFocus: Schema.optionalKey(Schema.Boolean) }),
  model: Schema.Boolean,
  message: Schema.Boolean,
}).make({
  init: () => false,
  update: ($, open) =>
    open ? true : $.set(false).run(HtmlCommand.focus(triggerRef, () => Component.noop)),
  view: (h, open) =>
    Menu(h, {
      ...h.props,
      key: "picker",
      triggerRef,
      label: "Choose",
      open,
      onOpenChange: (next) => next,
      trigger: ["Choose"],
      triggerClass: "",
      content: [h.button.on("click", false).children("First")],
    }),
});

for (const [props, initialFocus] of [
  [{}, true],
  [{ initialFocus: false }, false],
] as const) {
  test(
    `the menu ${!initialFocus ? "leaves focus on the trigger when requested" : "moves focus inside by default"}`,
    testEffect(() =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Picker, props);
        yield* play.click(HtmlLocator.role("button", { name: "Choose" }));
        const { host } = yield* TestHost.TestHost;
        assert(
          host.mounts().some(({ mount }) => isMatch(mount.args, { open: true, initialFocus })),
        );
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a picker can return focus to its trigger after choosing an item",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Picker, {});
      const trigger = HtmlLocator.role("button", { name: "Choose" });
      yield* play.click(trigger);
      yield* play.click(HtmlLocator.role("button", { name: "First" }));
      yield* play.expect(trigger).toBeFocused();
      assert.equal(play.root.get(trigger).attrs?.["aria-expanded"], "false");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "open menus render without static style attributes blocked by the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(Picker, {});
      yield* play.click(HtmlLocator.role("button", { name: "Choose" }));
      yield* play.expect(HtmlLocator.role("button", { name: "First" })).toExist();
      assert.equal(play.root.all(Locator.attr("style")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
