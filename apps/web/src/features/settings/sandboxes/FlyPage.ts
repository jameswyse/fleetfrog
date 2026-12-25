import { FlyToken } from "@fleetfrog/protocol/domain/sandbox";

import { sandboxProviderPage } from "./sandboxProviderPage.ts";

export const FlyPage = sandboxProviderPage("fly", {
  secret: FlyToken,
  label: "Token",
  placeholder: "fm2_ABC123…",
  invalid: "Enter a Fly.io Sprites token. It starts with fm2_.",
  explain: ({ connected }) => [
    ...(connected
      ? []
      : ["Fleet can then show admins your Fly.io Sprites, and which ones are running."]),
    "To make a token, run this on a computer where you're signed in to flyctl. The token can only read your Sprites and their logs, and it expires after a year. This works with Sprites 2 only.",
  ],
  command: "fly tokens create sprites --name fleetfrog --sprite '*=read' --expiry 8760h",
  create: () => ({
    text: "About Sprites tokens",
    href: "https://docs.fly.io/flyctl/cmd/fly_tokens_create_sprites",
  }),
  connect: (client, key) => client.ConnectSandboxes({ provider: "fly", key }),
  disconnecting:
    "The hub forgets the token, and Fleet stops showing your Sprites. To stop the token working everywhere, revoke it on Fly.io too.",
});
