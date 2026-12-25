import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";

import { connectionForm } from "./connectionForm.ts";
import { ConnectionStatus } from "./ConnectionStatus.ts";
import { disconnectDialog } from "./disconnectDialog.ts";

const Message = UiSchema.TaggedEnum({
  Connected: {},
  FoundNoButton: {},
  RequestedSecret: {},
  RequestedDisconnect: {},
  ClosedSecret: {},
  ClosedDisconnect: { disconnected: Schema.Boolean },
});

const Events = UiSchema.TaggedEnum({ LostFocus: {} });

const Connection = Schema.Struct({
  readAt: Schema.NullOr(Schema.DateTimeUtc),
  failure: Schema.NullOr(Schema.String),
});

export function connectionSection({
  reading,
  disconnecting,
  disconnect,
  ...form
}: Parameters<typeof connectionForm>[0] & {
  readonly reading: string;
  readonly disconnecting: string;
  readonly disconnect: Parameters<typeof disconnectDialog>[0]["disconnect"];
}) {
  const { service, label } = form;
  const noun = label.toLowerCase();

  const { Form } = connectionForm(form);
  const Disconnect = disconnectDialog({ service, consequence: disconnecting, disconnect });

  const replaceButton = Html.ref(`Replace the ${service} ${noun}`, "button");
  const disconnectButton = Html.ref(`Disconnect ${service}`, "button");

  return Html.component({
    name: `${service}Connection`,
    props: Schema.Struct({ connection: Schema.NullOr(Connection) }),
    model: Schema.Struct({ dialog: Schema.NullOr(Schema.Literals(["Secret", "Disconnect"])) }),
    message: Message,
    events: Events,
  }).make({
    init: () => ({ dialog: null }),
    update: {
      Connected: ($) => $.emit(Events.LostFocus()),
      FoundNoButton: ($) => $.emit(Events.LostFocus()),
      RequestedSecret: ($) => $.set({ dialog: "Secret" }),
      RequestedDisconnect: ($) => $.set({ dialog: "Disconnect" }),
      ClosedSecret: ($) =>
        $.set({ dialog: null }).run(
          HtmlCommand.focus(replaceButton, ({ found }) =>
            found ? Component.noop : Message.FoundNoButton(),
          ),
        ),
      ClosedDisconnect: ($, { disconnected }) => {
        const closed = $.set({ dialog: null });

        return disconnected
          ? closed
          : closed.run(HtmlCommand.focus(disconnectButton, () => Component.noop));
      },
    },
    view: (h, { dialog }) => {
      const { connection } = h.props;

      return h.div.class("space-y-8").children(
        connection !== null &&
          ConnectionStatus(h, {
            title: "Connected",
            reading,
            ...connection,
            actions: [
              Button(h, { onPress: Message.RequestedSecret() })
                .ref(replaceButton)
                .children(`Replace ${noun}`),
              Button(h, { onPress: Message.RequestedDisconnect() })
                .ref(disconnectButton)
                .children("Disconnect"),
            ],
          }),
        dialog !== "Secret" &&
          h.div.attr("hidden", connection === null ? undefined : "").children(
            SettingsSection(h, {
              title: `Connect ${service}`,
              children: [
                h.div.class("px-5 py-4 max-xs:px-3").children(
                  Form(h, {
                    key: "first",
                    props: { connected: connection !== null, account: null, dialog: null },
                    onEmit: { Done: () => Message.Connected() },
                  }),
                ),
              ],
            }),
          ),
        dialog === "Secret" &&
          Form(h, {
            key: "replacement",
            props: { connected: true, account: null, dialog: `Replace the ${service} ${noun}` },
            onEmit: { Done: () => Message.ClosedSecret() },
          }),
        dialog === "Disconnect" &&
          Disconnect(h, {
            key: "disconnect",
            props: { name: service },
            onEmit: {
              Closed: ({ disconnected }) => Message.ClosedDisconnect({ disconnected }),
            },
          }),
      );
    },
  });
}
