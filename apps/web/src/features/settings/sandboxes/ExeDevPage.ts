import { ExeDevToken } from "@fleetfrog/protocol/domain/sandbox";

import { exeDevGuide } from "../connections/credentialGuide.ts";
import { sandboxProviderPage } from "./sandboxProviderPage.ts";

export const ExeDevPage = sandboxProviderPage("exeDev", {
  secret: ExeDevToken,
  ...exeDevGuide,
  connect: (client, key) => client.ConnectSandboxes({ provider: "exeDev", key }),
  disconnecting:
    "The hub forgets the token, and Fleet stops showing your VMs. To stop the token working everywhere, remove its SSH key on exe.dev too.",
});
