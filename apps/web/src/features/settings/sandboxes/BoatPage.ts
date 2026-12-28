import { BoatKey } from "@fleetfrog/protocol/domain/sandbox";

import { boatGuide } from "../connections/credentialGuide.ts";
import { sandboxProviderPage } from "./sandboxProviderPage.ts";

export const BoatPage = sandboxProviderPage("boat", {
  secret: BoatKey,
  ...boatGuide,
  connect: (client, key) => client.ConnectSandboxes({ provider: "boat", key }),
  disconnecting:
    "The hub forgets the key, and Fleet stops showing your sandboxes. To stop the key working everywhere, revoke it on Boat too.",
});
