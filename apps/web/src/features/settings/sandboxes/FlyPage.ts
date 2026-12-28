import { FlyToken } from "@fleetfrog/protocol/domain/sandbox";

import { flyGuide } from "../connections/credentialGuide.ts";
import { sandboxProviderPage } from "./sandboxProviderPage.ts";

export const FlyPage = sandboxProviderPage("fly", {
  secret: FlyToken,
  ...flyGuide,
  connect: (client, key) => client.ConnectSandboxes({ provider: "fly", key }),
  disconnecting:
    "The hub forgets the token, and Fleet stops showing your Sprites. To stop the token working everywhere, revoke it on Fly.io too.",
});
