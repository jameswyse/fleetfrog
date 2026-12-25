import { ExeDevToken } from "@fleetfrog/protocol/domain/sandbox";

import { sandboxProviderPage } from "./sandboxProviderPage.ts";

export const ExeDevPage = sandboxProviderPage("exeDev", {
  secret: ExeDevToken,
  label: "Token",
  placeholder: "exe1.ABC123…",
  invalid: "Enter an exe.dev API token. It starts with exe1 or exe0.",
  explain: ({ connected }) => [
    ...(connected
      ? []
      : ["Fleet can then show admins your exe.dev VMs, and how busy each one is."]),
    "To make a token, run this on a computer that can sign in to exe.dev over SSH. The token can only list VMs and read their CPU, memory and disk use. It expires after a year.",
  ],
  command: "ssh exe.dev ssh-key generate-api-key --label=fleetfrog --cmds=ls,stat --exp=1y",
  create: () => ({ text: "About exe.dev tokens", href: "https://exe.dev/docs/https-api" }),
  connect: (client, key) => client.ConnectSandboxes({ provider: "exeDev", key }),
  disconnecting:
    "The hub forgets the token, and Fleet stops showing your VMs. To stop the token working everywhere, remove its SSH key on exe.dev too.",
});
