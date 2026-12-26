import { Effect, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, Spinner } from "#/ui/Button.ts";

import { emptyPanel } from "./overviewFeedback.ts";

const Message = UiSchema.TaggedEnum({ Pressed: {}, Waited: {} });
const Events = UiSchema.TaggedEnum({ Retried: {} });

const wait = Command.make("LoadFailed/wait", {}, () =>
  Effect.as(Effect.sleep("500 millis"), Message.Waited()),
);

const placesAbove = 'main :is(h1, h2, [role="region"])[tabindex="-1"]';

const focusPlaceAbove = Mount.make("FocusPlaceAbove", {}, (panel: HTMLElement) =>
  Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (!panel.contains(document.activeElement)) {
        return;
      }

      const place = [...document.querySelectorAll<HTMLElement>(placesAbove)].findLast(
        (candidate) => candidate.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING,
      );

      requestAnimationFrame(() => {
        if (document.activeElement === document.body) {
          place?.focus({ preventScroll: true });
        }
      });
    }),
  ).pipe(Effect.as(Component.noop)),
);

export const LoadFailed = Html.component({
  name: "LoadFailed",
  props: Schema.Struct({ message: Schema.String, waiting: Schema.Boolean }),
  model: Schema.Struct({ retrying: Schema.Boolean }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ retrying: false }),
  update: {
    Pressed: ($) => $.evolve({ retrying: true }).emit(Events.Retried()).run(wait.make({})),
    Waited: ($) => ($.props.waiting ? $.run(wait.make({})) : $.evolve({ retrying: false })),
  },
  view: (h, { retrying }) =>
    h.div
      .onMount(focusPlaceAbove())
      .class(emptyPanel)
      .children(
        h.p
          .key(retrying ? "earlier" : "latest")
          .attr("role", retrying ? undefined : "alert")
          .class("max-w-lg text-ink")
          .children(h.props.message),
        Button(h, {
          disabled: retrying,
          focusableWhenDisabled: true,
          onPress: Message.Pressed(),
        }).children(retrying && Spinner(h), retrying ? "Trying again…" : "Try again"),
      ),
});
