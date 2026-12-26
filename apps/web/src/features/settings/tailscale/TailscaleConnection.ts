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
      : ["Admins see each machine's Tailscale address, version and key expiry warnings."]),
    "Under Devices, give the OAuth credential only Read access to Core. It can list devices but can't change them.",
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
