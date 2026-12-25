import { GithubOwner, GithubToken } from "@fleetfrog/protocol/domain/github";

import { connectionForm } from "../connections/connectionForm.ts";

const longestTokenName = 40;

function newTokenAddress(owner: string | null) {
  const address = new URL("https://github.com/settings/personal-access-tokens/new");

  address.search = new URLSearchParams({
    name: (owner === null ? "FleetFrog" : `FleetFrog ${owner}`).slice(0, longestTokenName),
    ...(owner !== null && { target_name: owner }),
    expires_in: "366",
    pull_requests: "read",
  }).toString();

  return address.href;
}

const access =
  "The token can only read pull requests. Under Repository access on GitHub, choose All repositories or pick some.";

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
          "Repos can then show open pull requests for branches no machine has, and while every machine is asleep.",
          "Start with a token for your own account. This page then shows which organisations need their own.",
          access,
        ]
      : [
          access,
          `If ${account} is an organisation, one of its owners may need to approve the token.`,
        ],
  create: (account) => ({
    text: account === null ? "Create a token on GitHub" : `Create a token for ${account} on GitHub`,
    href: newTokenAddress(account),
  }),
  connect: (client, token, account) =>
    client.ConnectGithub({ owner: account === null ? null : GithubOwner.make(account), token }),
});
