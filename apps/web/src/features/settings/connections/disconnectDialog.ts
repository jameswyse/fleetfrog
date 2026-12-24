import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { save, SaveState } from "#/ui/SaveState.ts";

import type { DashboardClient, DashboardError } from "#/rpc/dashboardClient.ts";

const Message = UiSchema.TaggedEnum({
  Confirmed: {},
  Finished: { state: SaveState },
  Cancelled: {},
});

const Events = UiSchema.TaggedEnum({ Closed: { disconnected: Schema.Boolean } });

export function disconnectDialog({
  service,
  consequence,
  disconnect,
}: {
  readonly service: string;
  readonly consequence: string;
  readonly disconnect: (
    client: DashboardClient,
    name: string,
  ) => Effect.Effect<void, DashboardError>;
}) {
  class Disconnect extends Command.Service<Disconnect>()(`web/Disconnect${service}`, {
    args: { name: Schema.String },
    success: SaveState,
  }) {
    static readonly layer = this.toLayer(
      Effect.map(
        Hub,
        (hub) =>
          ({ name }) =>
            save(hub.write((client) => disconnect(client, name))),
      ),
    );
  }

  return Html.component({
    name: `Disconnect${service}`,
    props: Schema.Struct({ name: Schema.String }),
    model: Schema.Struct({ state: SaveState }),
    message: Message,
    events: Events,
  })
    .make({
      init: () => ({ state: SaveState.Idle() }),
      update: {
        Cancelled: ($) => $.emit(Events.Closed({ disconnected: false })),
        Finished: ($, { state }) =>
          state._tag === "Saved"
            ? $.emit(Events.Closed({ disconnected: true }))
            : $.evolve({ state }),
        Confirmed: ($) =>
          $.model.state._tag === "Saving"
            ? $.model
            : $.evolve({ state: SaveState.Saving() }).run(
                Disconnect.make({ name: $.props.name }).pipe(
                  Command.map((state) => Message.Finished({ state })),
                ),
              ),
      },
      view: (h, { state }) => {
        const pending = state._tag === "Saving";
        const { name } = h.props;

        return Dialog(h, {
          key: "disconnect",
          title: `Disconnect ${name}?`,
          open: true,
          onClose: Message.Cancelled(),
          dismissible: !pending,
          returnFocus: !pending,
          content: [
            h.div.class("space-y-4 text-sm").children(
              h.p(consequence),
              h.p
                .attr("role", "status")
                .class("text-danger empty:sr-only")
                .children(state._tag === "Failed" && state.message),
              h.div.class("flex flex-wrap justify-end gap-3").children(
                Button(h, { onPress: Message.Cancelled(), disabled: pending }).children("Cancel"),
                Button(h, {
                  tone: "danger",
                  onPress: Message.Confirmed(),
                  disabled: pending,
                }).children(pending ? "Disconnecting…" : `Disconnect ${name}`),
              ),
            ),
          ],
        });
      },
    })
    .pipe(Component.provide(Disconnect.layer));
}
