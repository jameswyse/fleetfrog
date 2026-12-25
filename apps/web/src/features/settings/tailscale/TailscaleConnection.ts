import { TailscaleClientSecret } from "@fleetfrog/protocol/domain/tailscale";

import { connectionSection } from "../connections/connectionSection.ts";

export const TailscaleConnection = connectionSection({
  service: "Tailscale",
  secret: TailscaleClientSecret,
  label: "Client secret",
  placeholder: "tskey-client-…",
  invalid: "Enter an OAuth client secret. It starts with tskey-client-.",
  explain: ({ connected }) => [
    ...(connected
      ? []
      : [
          "Fleet can then warn admins before a machine's Tailscale key expires, and show each machine's Tailscale address and version.",
        ]),
    "On Tailscale, create an OAuth credential with only Read for Core, under Devices. It can list your devices, but can't change anything.",
  ],
  create: () => ({
    text: "Create an OAuth credential on Tailscale",
    href: "https://console.tailscale.com/admin/settings/trust-credentials",
  }),
  connect: (client, clientSecret) => client.ConnectTailscale({ clientSecret }),
  reading: "Reading devices…",
  disconnect: (client) => client.DisconnectTailscale(),
  disconnecting:
    "The hub forgets the client secret and which devices you ignored, and stops warning you about expiring keys. To stop the secret working everywhere, revoke it on Tailscale too.",
});
