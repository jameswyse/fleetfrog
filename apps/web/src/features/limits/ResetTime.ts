import { DateTime, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Tooltip } from "effect/ui/kit";

import { dateAndTime } from "#/ui/dateFormats.ts";

const Message = UiSchema.TaggedEnum({ Changed: { open: Schema.Boolean } });

export const ResetTime = Html.component({
  name: "ResetTime",
  props: Schema.Struct({ at: Schema.DateTimeUtc, text: Schema.String }),
  model: Schema.Boolean,
  restore: false,
  message: Message,
}).make({
  init: () => false,
  update: { Changed: (_, { open }) => open },
  view: (h, open) => {
    const { at, text } = h.props;
    const exact = dateAndTime.format(DateTime.toDate(at));

    return Tooltip(h, {
      props: {
        open,
        describesTrigger: true,
        closeOnClick: false,
        delay: 0,
        positionMethod: "fixed",
      },
      onEmit: {
        RequestedOpen: () => Message.Changed({ open: true }),
        RequestedClose: () => Message.Changed({ open: false }),
      },
      view: (tip) =>
        h.div.class("contents").children(
          tip
            .trigger(
              h.button
                .attr("type", "button")
                .on("click", Message.Changed({ open: true }))
                .class(
                  "min-h-7 rounded text-start text-sm font-medium underline decoration-ink-muted/60 decoration-dotted underline-offset-4 tabular-nums hover:text-accent-text @min-[30rem]/window:text-base",
                ),
            )
            .children(text),
          tip
            .positioner(
              h.div.class(
                "m-0 max-w-[calc(100vw-1rem)] overflow-visible border-0 bg-transparent p-0",
              ),
            )
            .children(
              tip
                .popup(h.div.class("rounded-md bg-ink px-3 py-2 text-sm text-surface shadow-md"))
                .children(exact),
            ),
        ),
    });
  },
});
