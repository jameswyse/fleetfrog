import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { save, SaveState } from "#/ui/SaveState.ts";

class DisconnectGithub extends Command.Service<DisconnectGithub>()("web/DisconnectGithub", {
  args: {},
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => save(hub.write((client) => client.DisconnectGithub()))),
  );
}

const Message = UiSchema.TaggedEnum({ Confirmed: {}, Finished: { state: SaveState }, Closed: {} });
const Events = UiSchema.TaggedEnum({ Closed: {} });

export const DisconnectGithubDialog = Html.component({
  name: "DisconnectGithubDialog",
  props: Schema.Struct({}),
  model: Schema.Struct({ state: SaveState }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ state: SaveState.Idle() }),
    update: {
      Closed: ($) => $.emit(Events.Closed()),
      Finished: ($, { state }) =>
        state._tag === "Saved" ? $.emit(Events.Closed()) : $.evolve({ state }),
      Confirmed: ($) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.evolve({ state: SaveState.Saving() }).run(
              DisconnectGithub.make({}).pipe(Command.map((state) => Message.Finished({ state }))),
            ),
    },
    view: (h, { state }) => {
      const pending = state._tag === "Saving";

      return Dialog(h, {
        key: "disconnect-github",
        title: "Disconnect GitHub?",
        open: true,
        onClose: Message.Closed(),
        dismissible: !pending,
        returnFocus: !pending,
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p(
              "The hub forgets the token, and people see only the pull requests that machines find. To stop the token working everywhere, delete it on GitHub too.",
            ),
            h.p
              .attr("role", "status")
              .class("text-danger empty:hidden")
              .children(state._tag === "Failed" && state.message),
            h.div.class("flex flex-wrap justify-end gap-3").children(
              Button(h, { onPress: Message.Closed(), disabled: pending }).children("Cancel"),
              Button(h, {
                tone: "danger",
                onPress: Message.Confirmed(),
                disabled: pending,
              }).children(pending ? "Disconnecting…" : "Disconnect GitHub"),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(DisconnectGithub.layer));
