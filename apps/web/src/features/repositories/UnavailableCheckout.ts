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

const selection = { machineId: MachineId, path: Schema.String, scannedAt: Schema.DateTimeUtc };

const Message = UiSchema.TaggedEnum({
  Requested: {},
  Cancelled: {},
  Confirmed: {},
  Forgotten: {},
  Failed: { message: Schema.String },
});

class ForgetCheckout extends Command.Service<ForgetCheckout>()("web/ForgetCheckout", {
  args: selection,
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .write((client) => client.ForgetCheckout(input))
          .pipe(
            Effect.match({
              onSuccess: () => Message.Forgotten(),
              onFailure: ({ message }) => Message.Failed({ message }),
            }),
          ),
    ),
  );
}

export const UnavailableCheckout = Html.component({
  name: "UnavailableCheckout",
  props: Schema.Struct(selection),
  model: Schema.Struct({ confirming: Schema.Boolean, error: Schema.String }),
  message: Message,
  queries: { session: { query: CurrentSession, args: () => ({}) } },
})
  .make({
    init: () => ({ confirming: false, error: "" }),
    update: {
      Requested: ($) => $.evolve({ confirming: true, error: "" }),
      Cancelled: ($) => $.evolve({ confirming: false }),
      Confirmed: ($) => $.evolve({ error: "" }).run(ForgetCheckout.make($.props)),
      Forgotten: ($) => $.evolve({ confirming: false }),
      Failed: ($, { message }) => $.evolve({ error: message }),
    },
    view: (h, { confirming, error }) => {
      const pending = h.isRunning(ForgetCheckout);

      return h.div.class("flex flex-wrap items-center justify-between gap-2 text-sm").children(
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
          Dialog(h, {
            key: "forget",
            title: "Forget this checkout?",
            open: true,
            dismissible: !pending,
            onClose: Message.Cancelled(),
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
                      Button(h, { disabled: pending, onPress: Message.Cancelled() }).children(
                        "Cancel",
                      ),
                      Button(h, { disabled: pending, onPress: Message.Confirmed() }).children(
                        pending ? "Forgetting…" : "Forget checkout",
                      ),
                    ),
                ),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide(ForgetCheckout.layer));
