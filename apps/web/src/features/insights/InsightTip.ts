import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Tooltip } from "effect/ui/kit";

const Message = UiSchema.TaggedEnum({ Changed: { open: Schema.Boolean } });

export const InsightTipProps = Schema.Struct({
  text: Schema.String,
  hint: Schema.String,
  link: Schema.optionalKey(Schema.Struct({ href: Schema.String, action: Schema.String })),
  muted: Schema.optionalKey(Schema.Boolean),
});

export const InsightTip = Html.component({
  name: "InsightTip",
  props: InsightTipProps,
  model: Schema.Boolean,
  restore: false,
  message: Message,
}).make({
  init: () => false,
  update: { Changed: (_, { open }) => open },
  view: (h, open) => {
    const { text, hint, link, muted } = h.props;
    const label = text.replace("↑", "Up").replace("↓", "Down").replace(" pp", " percentage points");

    return Tooltip(h, {
      props: {
        open,
        describesTrigger: true,
        closeOnClick: false,
        delay: 0,
        side: muted ? "bottom" : "top",
        positionMethod: "fixed",
      },
      onEmit: {
        RequestedOpen: () => Message.Changed({ open: true }),
        RequestedClose: () => Message.Changed({ open: false }),
      },
      view: (tip) =>
        h.div.class("contents").children(
          link
            ? tip
                .trigger(
                  h.a
                    .attrs({ href: link.href, "aria-label": `${label}, ${link.action}` })
                    .class(
                      "inline-flex min-h-7 items-center relative after:absolute after:inset-y-0 after:start-0 after:min-w-6 rounded-sm underline decoration-dotted underline-offset-4 hover:decoration-solid",
                      !muted && "text-accent-text",
                    ),
                )
                .children(text)
            : tip
                .trigger(
                  h.button
                    .attrs({ type: "button", "aria-label": label })
                    .class(
                      "relative cursor-help rounded-sm text-start after:absolute after:inset-0 after:min-h-6 after:min-w-6",
                    )
                    .on("click", Message.Changed({ open: true })),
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
                .children(hint),
            ),
        ),
    });
  },
});
