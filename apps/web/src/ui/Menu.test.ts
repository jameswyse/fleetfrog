import { Effect, Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test, isMatch } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { Menu } from "./Menu.ts";

const Picker = Html.component({
  name: "Picker",
  props: Schema.Struct({ initialFocus: Schema.optionalKey(Schema.Boolean) }),
  model: Schema.Boolean,
  message: Schema.Boolean,
}).make({
  init: () => false,
  update: (_, open) => open,
  view: (h, open) =>
    Menu(h, {
      ...h.props,
      key: "picker",
      label: "Choose",
      open,
      onOpenChange: (next) => next,
      trigger: ["Choose"],
      triggerClass: "",
      content: [h.button("First")],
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
