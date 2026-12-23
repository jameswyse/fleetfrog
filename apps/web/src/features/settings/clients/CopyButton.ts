import { Effect, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { copyText } from "#/ui/copyText.ts";

const Message = UiSchema.TaggedEnum({
  RequestedCopy: {},
  FinishedCopy: { success: Schema.Boolean },
});

const Text = Schema.Redacted(Schema.String);

const copy = Command.make("Clients/copy", { args: { text: Text } }, ({ text }) =>
  Effect.map(copyText(Redacted.value(text)), (success) => Message.FinishedCopy({ success })),
);

export function canCopy() {
  return globalThis.isSecureContext && "clipboard" in navigator;
}

export const CopyButton = Html.component({
  name: "CopyButton",
  props: Schema.Struct({
    text: Text,
    label: Schema.String,
    tone: Schema.Literals(["primary", "secondary"]),
    align: Schema.Literals(["start", "end"]),
    whenRefused: Schema.String,
  }),
  model: Schema.Struct({ copied: Schema.NullOr(Schema.Boolean) }),
  message: Message,
}).make({
  init: () => ({ copied: null }),
  update: {
    RequestedCopy: ($) => $.evolve({ copied: null }).run(copy.make({ text: $.props.text })),
    FinishedCopy: ($, { success }) => $.evolve({ copied: success }),
  },
  view: (h, { copied }) =>
    h.div
      .class(
        "flex flex-wrap items-center gap-x-3 gap-y-1 " +
          (h.props.align === "end" ? "sm:flex-row-reverse" : ""),
      )
      .children(
        canCopy() &&
          Button(h, { tone: h.props.tone, onPress: Message.RequestedCopy() }).children(
            h.props.label,
          ),
        h.p
          .attr("role", "status")
          .class("text-sm text-ink-muted empty:sr-only")
          .children(copied === true && "Copied", copied === false && h.props.whenRefused),
      ),
});
