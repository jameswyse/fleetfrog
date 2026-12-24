import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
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
          "Fleet can show which of your Boat.dev sandboxes are awake, and what Boat says they cost this month. Only admins see them.",
        ]),
    "Create a key with only the sandbox.read action, so FleetFrog can look but never change anything. To see an organisation's sandboxes, select it on Boat first. Keys expire, so choose how long this one lasts.",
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

const disconnect = Html.ref("DisconnectBoat", "button");

const Message = UiSchema.TaggedEnum({
  RequestedDisconnect: {},
  ClosedDisconnect: { disconnected: Schema.Boolean },
});

export const BoatPage = Html.component({
  name: "BoatPage",
  props: Schema.Struct({}),
  model: Schema.Struct({ disconnecting: Schema.Boolean }),
  message: Message,
  queries: { fleet: fleetQuery, boat: { query: LiveBoat, args: () => ({}) } },
})
  .make({
    init: () => ({ disconnecting: false }),
    update: {
      RequestedDisconnect: ($) => $.set({ disconnecting: true }),
      ClosedDisconnect: ($, { disconnected }) => {
        const closed = $.set({ disconnecting: false });

        return disconnected
          ? closed
          : closed.run(HtmlCommand.focus(disconnect, () => Component.noop));
      },
    },
    view: (h, { disconnecting }) => {
      const { boat, fleet } = h.queries;
      const read = AsyncResult.isSuccess(boat) ? boat.value : null;

      return SidebarPage(h, {
        title: "Boat",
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
              disconnect: Button(h, { onPress: Message.RequestedDisconnect() })
                .ref(disconnect)
                .children("Disconnect"),
            }),
          read?._tag === "Ready" &&
            SettingsSection(h, {
              title: read.value === null ? "Connect Boat" : "Replace the key",
              children: [
                h.div.class("px-5 py-4").children(
                  KeyForm(h, {
                    key: "key",
                    props: { connected: read.value !== null, account: null },
                  }),
                ),
              ],
            }),
          disconnecting &&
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
