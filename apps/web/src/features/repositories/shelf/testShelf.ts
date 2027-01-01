import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import type { Play } from "effect/ui/testing";

export const menuAction = (name: string) => HtmlLocator.role("menuitem", { name });

export const openRowMenu = (
  play: Pick<Play.Play<unknown, unknown, unknown>, "fire">,
  row: string,
) =>
  play.fire(HtmlLocator.role("button", { name: `Actions for ${row}` }), "contextmenu", {
    x: 0,
    y: 0,
    pointerType: "mouse",
  });

const answerMenu = Effect.fnUntraced(function* (answer: {
  readonly _tag: string;
  readonly open?: boolean;
}) {
  const { host } = yield* TestHost.TestHost;

  yield* TestHost.settle;
  host
    .mounts()
    .find(({ mount }) => mount.name === "TrackMenu")
    ?.answer(answer);
  yield* TestHost.settle;
});

export const pickRowAction = Effect.fnUntraced(function* (
  play: Pick<Play.Play<unknown, unknown, unknown>, "fire" | "click">,
  row: string,
  action: string,
) {
  yield* openRowMenu(play, row);
  yield* answerMenu({ _tag: "ShowedPopup" });
  yield* play.click(menuAction(action));
  yield* answerMenu({ _tag: "FinishedTransition", open: false });
});
