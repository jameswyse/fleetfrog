import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

export const CheckoutReading = Schema.Struct({
  machineId: MachineId,
  path: Schema.String,
  scannedAt: Schema.DateTimeUtc,
});

const ForgetMessage = UiSchema.TaggedEnum({
  Cancelled: {},
  Confirmed: {},
  Forgotten: {},
  Failed: { message: Schema.String },
});

const ForgetEvents = UiSchema.TaggedEnum({ Closed: {} });

class ForgetCheckout extends Command.Service<ForgetCheckout>()("web/ForgetCheckout", {
  args: CheckoutReading.fields,
  success: ForgetMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .write((client) => client.ForgetCheckout(input))
          .pipe(
            Effect.match({
              onSuccess: () => ForgetMessage.Forgotten(),
              onFailure: ({ message }) => ForgetMessage.Failed({ message }),
            }),
          ),
    ),
  );
}

export const ForgetCheckoutDialog = Html.component({
  name: "ForgetCheckoutDialog",
  props: CheckoutReading,
  model: Schema.Struct({ error: Schema.String }),
  message: ForgetMessage,
  events: ForgetEvents,
})
  .make({
    init: () => ({ error: "" }),
    update: {
      Cancelled: ($) => $.emit(ForgetEvents.Closed()),
      Confirmed: ($) => $.evolve({ error: "" }).run(ForgetCheckout.make($.props)),
      Forgotten: ($) => $.emit(ForgetEvents.Closed()),
      Failed: ($, { message }) => $.evolve({ error: message }),
    },
    view: (h, { error }) => {
      const pending = h.isRunning(ForgetCheckout);

      return Dialog(h, {
        key: "forget",
        title: "Forget this checkout?",
        open: true,
        dismissible: !pending,
        onClose: ForgetMessage.Cancelled(),
        content: [
          h.div
            .class("space-y-4 text-sm")
            .children(
              h.p.class("font-mono break-all").children(h.props.path),
              h.p(
                "This removes the last reading from FleetFrog for everyone. Your files stay where they are. The checkout will reappear if the agent finds it again.",
              ),
              error && h.p.attr("role", "alert").class("text-danger").children(error),
              h.div
                .class("flex flex-wrap justify-end gap-3")
                .children(
                  Button(h, { disabled: pending, onPress: ForgetMessage.Cancelled() }).children(
                    "Cancel",
                  ),
                  Button(h, { disabled: pending, onPress: ForgetMessage.Confirmed() }).children(
                    pending ? "Forgetting…" : "Forget checkout",
                  ),
                ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(ForgetCheckout.layer));

const Message = UiSchema.TaggedEnum({ Requested: {}, Closed: {} });

export const UnavailableCheckout = Html.component({
  name: "UnavailableCheckout",
  props: CheckoutReading,
  model: Schema.Struct({ confirming: Schema.Boolean }),
  message: Message,
  queries: { session: { query: CurrentSession, args: () => ({}) } },
}).make({
  init: () => ({ confirming: false }),
  update: {
    Requested: ($) => $.evolve({ confirming: true }),
    Closed: ($) => $.evolve({ confirming: false }),
  },
  view: (h, { confirming }) =>
    h.div.class("flex flex-wrap items-center justify-between gap-2 text-sm").children(
      h.div.children(
        h.p
          .class("text-changes")
          .children(
            "Unavailable · Last read ",
            RelativeTime(h, { key: "read", props: { at: h.props.scannedAt } }),
          ),
        h.p
          .class("text-ink-muted")
          .children("Reconnect the drive or check that the agent can still read this folder."),
      ),
      isAdmin(h.queries.session) &&
        Button(h, { size: "compact", tone: "quiet", onPress: Message.Requested() }).children(
          "Forget checkout…",
        ),
      confirming &&
        ForgetCheckoutDialog(h, {
          key: "forget",
          props: h.props,
          onEmit: { Closed: () => Message.Closed() },
        }),
    ),
});
