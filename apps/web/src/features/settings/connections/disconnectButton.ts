import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { save, SaveState } from "#/ui/SaveState.ts";

import type { DashboardClient, DashboardError } from "#/rpc/dashboardClient.ts";

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Confirmed: {},
  Finished: { state: SaveState },
  Closed: {},
});

export function disconnectButton({
  service,
  consequence,
  disconnect,
}: {
  readonly service: string;
  readonly consequence: string;
  readonly disconnect: (client: DashboardClient) => Effect.Effect<void, DashboardError>;
}) {
  class Disconnect extends Command.Service<Disconnect>()(`web/Disconnect${service}`, {
    args: {},
    success: SaveState,
  }) {
    static readonly layer = this.toLayer(
      Effect.map(Hub, (hub) => () => save(hub.write(disconnect))),
    );
  }

  return Html.component({
    name: `Disconnect${service}`,
    props: Schema.Struct({}),
    model: Schema.Struct({ open: Schema.Boolean, state: SaveState }),
    message: Message,
  })
    .make({
      init: () => ({ open: false, state: SaveState.Idle() }),
      update: {
        Opened: ($) => $.set({ open: true, state: SaveState.Idle() }),
        Closed: ($) => $.evolve({ open: false }),
        Finished: ($, { state }) => $.set({ open: state._tag !== "Saved", state }),
        Confirmed: ($) =>
          $.model.state._tag === "Saving"
            ? $.model
            : $.evolve({ state: SaveState.Saving() }).run(
                Disconnect.make({}).pipe(Command.map((state) => Message.Finished({ state }))),
              ),
      },
      view: (h, { open, state }) => {
        const pending = state._tag === "Saving";

        return h.div.children(
          Button(h, { onPress: Message.Opened() }).children("Disconnect"),
          open &&
            Dialog(h, {
              key: "disconnect",
              title: `Disconnect ${service}?`,
              open: true,
              onClose: Message.Closed(),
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
                    Button(h, { onPress: Message.Closed(), disabled: pending }).children("Cancel"),
                    Button(h, {
                      tone: "danger",
                      onPress: Message.Confirmed(),
                      disabled: pending,
                    }).children(pending ? "Disconnecting…" : `Disconnect ${service}`),
                  ),
                ),
              ],
            }),
        );
      },
    })
    .pipe(Component.provide(Disconnect.layer));
}
