import { BoatKey } from "@fleetfrog/protocol/domain/sandbox";

import { sandboxProviderPage } from "./sandboxProviderPage.ts";

export const BoatPage = sandboxProviderPage("boat", {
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
  connect: (client, key) => client.ConnectSandboxes({ provider: "boat", key }),
  disconnecting:
    "The hub forgets the key, and Fleet stops showing your sandboxes. To stop the key working everywhere, revoke it on Boat too.",
});
