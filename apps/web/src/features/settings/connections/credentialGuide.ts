import type { connectionForm } from "./connectionForm.ts";

type CredentialGuide = { readonly permissions: string } & Pick<
  Parameters<typeof connectionForm>[0],
  "create" | "explain" | "command" | "placeholder" | "label" | "invalid"
>;

const longestTokenName = 40;

function newTokenAddress(owner: string | null, permissions: ReadonlyArray<string>) {
  const address = new URL("https://github.com/settings/personal-access-tokens/new");

  address.search = new URLSearchParams({
    name: (owner === null ? "FleetFrog" : `FleetFrog ${owner}`).slice(0, longestTokenName),
    ...(owner !== null && { target_name: owner }),
    expires_in: "366",
    pull_requests: "read",
    ...Object.fromEntries(permissions.map((name) => [name, "read"])),
  }).toString();

  return address.href;
}

const access =
  "Select the repos to include and give the token read access to Pull requests. For workflow results and running jobs in private repos, add read access to Actions.";

export const githubGuide: CredentialGuide = {
  permissions:
    "Select repositories. Grant read access to Pull requests. For workflow results and running jobs, add Actions. For costs, add Plan (personal) or Administration (organisation).",
  label: "Token",
  placeholder: "github_pat_…",
  invalid: "Enter a fine-grained token. It starts with github_pat_.",
  explain: ({ account }) =>
    account === null
      ? ["Connect your account first to see which organisations need separate tokens.", access]
      : [
          access,
          `If ${account} is an organisation, one of its owners may need to approve the token.`,
        ],
  create: (account, permissions) => ({
    text: account === null ? "Create a token on GitHub" : `Create a token for ${account} on GitHub`,
    href: newTokenAddress(account, permissions),
  }),
};

export const tailscaleGuide: CredentialGuide = {
  permissions: "Devices → Core → Read only.",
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
};

export const boatGuide: CredentialGuide = {
  permissions:
    "Grant sandbox.read only. For organisation sandboxes, select the organisation first.",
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
};

export const exeDevGuide: CredentialGuide = {
  permissions: "Run over SSH for read-only access to ls and stat.",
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
};

export const flyGuide: CredentialGuide = {
  permissions: "Run with flyctl for read-only access to Sprites 2 and their logs.",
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
};
