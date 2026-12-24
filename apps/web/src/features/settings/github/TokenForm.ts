import { GithubToken } from "@fleetfrog/protocol/domain/github";

import { connectionForm } from "../connections/connectionForm.ts";

export const { Connect: ConnectGithub, Form: TokenForm } = connectionForm({
  service: "GitHub",
  secret: GithubToken,
  label: "Token",
  placeholder: "github_pat_…",
  invalid: "Enter a fine-grained token. It starts with github_pat_.",
  purpose: [
    "The hub can read open pull requests from GitHub itself. People then see them in Repos when no machine has the branch, and while every machine is asleep.",
    "Everyone who can see a repository in FleetFrog will see its open pull requests, even if they can't open it on GitHub.",
  ],
  advice:
    "Use a fine-grained token that can only read pull requests. It covers repositories of one person or organisation, and you choose which ones on GitHub.",
  create: {
    text: "Create a token on GitHub",
    href: "https://github.com/settings/personal-access-tokens/new?name=FleetFrog&pull_requests=read",
  },
  connect: (client, token) => client.ConnectGithub({ token }),
});
