import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { CancelTarget } from "@fleetfrog/protocol/dashboard/rpcs";

const Message = UiSchema.TaggedEnum({
  RequestedCancellation: {},
  Acknowledged: {},
  FailedToConfirm: { message: Schema.String },
});

class Cancel extends Command.Service<Cancel>()("web/Cancel", {
  args: { target: CancelTarget },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ target }) =>
          hub
            .write((client) => client.Cancel({ target }))
            .pipe(
              Effect.match({
                onSuccess: () => Message.Acknowledged(),
                onFailure: ({ message }) => Message.FailedToConfirm({ message }),
              }),
            ),
    ),
  );
}

export const CancelButton = Html.component({
  name: "CancelButton",
  props: Schema.Struct({ target: CancelTarget, subject: Schema.optionalKey(Schema.String) }),
  message: Message,
  model: Schema.Struct({ pending: Schema.Boolean, error: Schema.String }),
  restore: false,
})
  .make({
    init: () => ({ pending: false, error: "" }),
    update: {
      RequestedCancellation: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: "" }).run(Cancel.make({ target: $.props.target })),
      Acknowledged: ($) => $.evolve({ pending: false }),
      FailedToConfirm: ($, { message }) => $.evolve({ pending: false, error: message }),
    },
    view: (h, { pending, error }) => {
      const { target, subject } = h.props;
      const text = pending ? "Cancelling…" : target._tag === "Batch" ? "Cancel the rest" : "Cancel";

      return h.div.class("text-end").children(
        Button(h, { tone: "quiet", disabled: pending, onPress: Message.RequestedCancellation() })
          .attr("aria-label", subject && `${text} ${subject}`)
          .children(text),
        h.p.attr("role", "alert").class("text-sm text-danger empty:hidden").children(error),
      );
    },
  })
  .pipe(Component.provide(Cancel.layer));
