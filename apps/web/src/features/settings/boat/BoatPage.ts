import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { BoatKey } from "@fleetfrog/protocol/domain/boat";

import { connectionForm } from "../connections/connectionForm.ts";
import { ConnectionStatus } from "../connections/ConnectionStatus.ts";
import { disconnectButton } from "../connections/disconnectButton.ts";
import { LiveBoat } from "./liveBoat.ts";

const { Form: KeyForm } = connectionForm({
  service: "Boat",
  secret: BoatKey,
  label: "Key",
  placeholder: "boat_…",
  invalid: "Enter a Boat API key. It starts with boat_.",
  purpose: [
    "Fleet can show which of your Boat.dev sandboxes are awake, and what Boat says they cost this month. Only admins see them.",
  ],
  advice:
    "Create a key with only the sandbox.read action, so FleetFrog can look but never change anything. To see an organisation's sandboxes, select it on Boat first. Keys expire, so choose how long this one lasts.",
  create: { text: "Create a key on Boat", href: "https://boat.dev/dashboard?tab=api-keys" },
  connect: (client, key) => client.ConnectBoat({ key }),
});

const DisconnectBoat = disconnectButton({
  service: "Boat",
  consequence:
    "The hub forgets the key, and Fleet stops showing your sandboxes. To stop the key working everywhere, revoke it on Boat too.",
  disconnect: (client) => client.DisconnectBoat(),
});

export const BoatPage = Html.component({
  name: "BoatPage",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery, boat: { query: LiveBoat, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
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
              disconnect: DisconnectBoat(h, { key: "disconnect", props: {} }),
            }),
          read?._tag === "Ready" &&
            KeyForm(h, { key: "key", props: { connected: read.value !== null } }),
        ],
      });
    },
  })
  .pipe(Component.provide(LiveBoat.layer));
