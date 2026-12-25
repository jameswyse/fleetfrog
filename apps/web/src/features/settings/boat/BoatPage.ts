import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { BoatKey } from "@fleetfrog/protocol/domain/boat";

import { connectionForm } from "../connections/connectionForm.ts";
import { ConnectionStatus } from "../connections/ConnectionStatus.ts";
import { disconnectDialog } from "../connections/disconnectDialog.ts";
import { LiveBoat } from "./liveBoat.ts";

const { Form: KeyForm } = connectionForm({
  service: "Boat",
  secret: BoatKey,
  label: "Key",
  placeholder: "boat_…",
  invalid: "Enter a Boat API key. It starts with boat_.",
  explain: ({ connected }) => [
    ...(connected
      ? []
      : [
          "Fleet can then show admins which Boat.dev sandboxes are awake, and what they cost this month.",
        ]),
    "Give the key only the sandbox.read action, so FleetFrog can't change anything. For an organisation's sandboxes, select it on Boat first.",
  ],
  create: () => ({
    text: "Create a key on Boat",
    href: "https://boat.dev/dashboard?tab=api-keys",
  }),
  connect: (client, key) => client.ConnectBoat({ key }),
});

const DisconnectBoat = disconnectDialog({
  service: "Boat",
  consequence:
    "The hub forgets the key, and Fleet stops showing your sandboxes. To stop the key working everywhere, revoke it on Boat too.",
  disconnect: (client) => client.DisconnectBoat(),
});

const heading = Html.ref("BoatHeading", "h1");
const replaceKey = Html.ref("ReplaceBoatKey", "button");
const disconnect = Html.ref("DisconnectBoat", "button");

const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

const Message = UiSchema.TaggedEnum({
  Connected: {},
  FoundNoButton: {},
  RequestedKey: {},
  RequestedDisconnect: {},
  ClosedKey: {},
  ClosedDisconnect: { disconnected: Schema.Boolean },
});

export const BoatPage = Html.component({
  name: "BoatPage",
  props: Schema.Struct({}),
  model: Schema.Struct({ dialog: Schema.NullOr(Schema.Literals(["Key", "Disconnect"])) }),
  message: Message,
  queries: { fleet: fleetQuery, boat: { query: LiveBoat, args: () => ({}) } },
})
  .make({
    init: () => ({ dialog: null }),
    update: {
      Connected: ($) => $.run(focusHeading),
      FoundNoButton: ($) => $.run(focusHeading),
      RequestedKey: ($) => $.set({ dialog: "Key" }),
      RequestedDisconnect: ($) => $.set({ dialog: "Disconnect" }),
      ClosedKey: ($) =>
        $.set({ dialog: null }).run(
          HtmlCommand.focus(replaceKey, ({ found }) =>
            found ? Component.noop : Message.FoundNoButton(),
          ),
        ),
      ClosedDisconnect: ($, { disconnected }) => {
        const closed = $.set({ dialog: null });

        return disconnected
          ? closed
          : closed.run(HtmlCommand.focus(disconnect, () => Component.noop));
      },
    },
    view: (h, { dialog }) => {
      const { boat, fleet } = h.queries;
      const read = AsyncResult.isSuccess(boat) ? boat.value : null;

      return SidebarPage(h, {
        title: "Boat",
        heading,
        content: [
          read === null && waitingForHub(h, fleet, "settings"),
          read?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-16 text-center text-sm text-danger")
              .children(read.message),
          read?._tag === "Ready" &&
            read.value !== null &&
            ConnectionStatus(h, {
              title: "Connected",
              reading: "Reading sandboxes…",
              readAt: read.value.reading?.readAt ?? null,
              failure: read.value.failure,
              actions: [
                Button(h, { onPress: Message.RequestedKey() })
                  .ref(replaceKey)
                  .children("Replace key"),
                Button(h, { onPress: Message.RequestedDisconnect() })
                  .ref(disconnect)
                  .children("Disconnect"),
              ],
            }),
          read?._tag === "Ready" &&
            dialog !== "Key" &&
            h.div.attr("hidden", read.value === null ? undefined : "").children(
              SettingsSection(h, {
                title: "Connect Boat",
                children: [
                  h.div.class("px-5 py-4").children(
                    KeyForm(h, {
                      key: "first",
                      props: { connected: read.value !== null, account: null },
                      onEmit: { Saved: () => Message.Connected() },
                    }),
                  ),
                ],
              }),
            ),
          dialog === "Key" &&
            Dialog(h, {
              key: "key",
              title: "Replace the Boat key",
              open: true,
              onClose: Message.ClosedKey(),
              content: [
                KeyForm(h, {
                  key: "replacement",
                  props: { connected: true, account: null },
                  onEmit: { Saved: () => Message.ClosedKey() },
                }),
              ],
            }),
          dialog === "Disconnect" &&
            DisconnectBoat(h, {
              key: "disconnect",
              props: { name: "Boat" },
              onEmit: {
                Closed: ({ disconnected }) => Message.ClosedDisconnect({ disconnected }),
              },
            }),
        ],
      });
    },
  })
  .pipe(Component.provide(LiveBoat.layer));
