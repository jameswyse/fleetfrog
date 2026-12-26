import { GithubOwner, GithubToken } from "@fleetfrog/protocol/domain/github";

import { connectionForm } from "../connections/connectionForm.ts";

const longestTokenName = 40;

export const githubPermissions = (owner: "personal" | "organisation" | "unknown") => [
  {
    name: owner === "personal" ? "plan" : "organization_administration",
    label: "Show this month's GitHub Actions cost",
    hint:
      owner === "personal"
        ? "Adds read-only access to your GitHub plan."
        : "Adds read-only access to Administration, including other organisation settings. You must be an organisation admin." +
          (owner === "unknown" ? " For a personal account, select Plan instead on GitHub." : ""),
  },
  {
    name: "actions",
    label: "Show running GitHub Actions jobs",
    hint: "Adds read-only access to Actions for private repositories. Public jobs can already appear.",
  },
];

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
  "Give the token read-only access to pull requests. Under Repository access, choose All repositories or select specific ones.";

export const { Connect: ConnectGithub, Form: TokenForm } = connectionForm({
  service: "GitHub",
  secret: GithubToken,
  label: "Token",
  placeholder: "github_pat_…",
  invalid: "Enter a fine-grained token. It starts with github_pat_.",
  risk: ({ account }) =>
    account === null
      ? "Everyone who can see a repository in FleetFrog will see its open pull requests, even if they can't open it on GitHub."
      : null,
  explain: ({ account }) =>
    account === null
      ? [
          "See open pull requests for all branches, even when your machines are offline.",
          "Connect your account first to see which organisations need separate tokens.",
          access,
        ]
      : [
          access,
          `If ${account} is an organisation, one of its owners may need to approve the token.`,
        ],
  create: (account, permissions) => ({
    text: account === null ? "Create a token on GitHub" : `Create a token for ${account} on GitHub`,
    href: newTokenAddress(account, permissions),
  }),
  connect: (client, token, account) =>
    client.ConnectGithub({ owner: account === null ? null : GithubOwner.make(account), token }),
});
