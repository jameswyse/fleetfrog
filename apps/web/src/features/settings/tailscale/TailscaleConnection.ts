import { TailscaleClientSecret } from "@fleetfrog/protocol/domain/tailscale";

import { connectionSection } from "../connections/connectionSection.ts";
import { tailscaleGuide } from "../connections/credentialGuide.ts";

export const TailscaleConnection = connectionSection({
  service: "Tailscale",
  secret: TailscaleClientSecret,
  ...tailscaleGuide,
  connect: (client, clientSecret) => client.ConnectTailscale({ clientSecret }),
  reading: "Reading devices…",
  disconnect: (client) => client.DisconnectTailscale(),
  disconnecting:
    "The hub forgets the client secret and which devices you ignored, and stops warning you about expiring keys. To stop the secret working everywhere, revoke it on Tailscale too.",
});
