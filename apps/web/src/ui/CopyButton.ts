import { Effect, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { Button } from "#/ui/Button.ts";
import { copyText } from "#/ui/copyText.ts";
import { notice } from "#/ui/notice.ts";

const Message = UiSchema.TaggedEnum({
  RequestedCopy: {},
  FinishedCopy: { success: Schema.Boolean },
});

const Text = Schema.Redacted(Schema.String);

const copy = Command.make("CopyButton/copy", { args: { text: Text } }, ({ text }) =>
  Effect.map(copyText(Redacted.value(text)), (success) => Message.FinishedCopy({ success })),
);

const copied = notice("copy");

export const CopyButton = Html.component({
  name: "CopyButton",
  props: Schema.Struct({
    text: Text,
    label: Schema.String,
    context: Schema.optionalKey(Schema.String),
    tone: Schema.Literals(["primary", "secondary"]),
    whenCopied: Schema.String,
    whenRefused: Schema.String,
  }),
  model: Schema.Null,
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
}).make({
  init: () => null,
  update: {
    RequestedCopy: ($) =>
      $.send(ToastProvider, copied.cleared).run(copy.make({ text: $.props.text })),
    FinishedCopy: ($, { success }) =>
      $.send(
        ToastProvider,
        success ? copied.confirmed($.props.whenCopied) : copied.failed($.props.whenRefused),
      ),
  },
  view: (h) =>
    Button(h, { tone: h.props.tone, onPress: Message.RequestedCopy() }).children(
      h.props.label,
      h.props.context &&
        h.span.class("sr-only").attr("data-personal", "").children(` ${h.props.context}`),
    ),
});
