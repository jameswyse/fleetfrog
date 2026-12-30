import { GithubOwner, GithubToken } from "@fleetfrog/protocol/domain/github";

import { connectionForm } from "../connections/connectionForm.ts";
import { githubGuide } from "../connections/credentialGuide.ts";

export const githubPermissions = (owner: "personal" | "organisation" | "unknown") => [
  {
    name: owner === "personal" ? "plan" : "organization_administration",
    label: "Show this month's GitHub Actions cost",
    hint:
      owner === "personal"
        ? ["Adds read-only access to your GitHub plan."]
        : [
            "Adds read-only ",
            { strong: "Administration" },
            " access under ",
            { strong: "Organization permissions" },
            " on GitHub. This also lets the token read other organisation settings. You must be an organisation owner." +
              (owner === "unknown"
                ? " For a personal account, select Plan instead on GitHub."
                : ""),
          ],
  },
  {
    name: "actions",
    label: "Show GitHub Actions results and running jobs for private repos",
    hint: ["Adds read-only access to Actions."],
  },
];

export const { Connect: ConnectGithub, Form: TokenForm } = connectionForm({
  service: "GitHub",
  secret: GithubToken,
  ...githubGuide,
  risk: ({ account }) =>
    account === null
      ? "Everyone who can see a repo in FleetFrog will see its open pull requests, even if they can't open it on GitHub."
      : null,
  connect: (client, token, account) =>
    client.ConnectGithub({ owner: account === null ? null : GithubOwner.make(account), token }),
});
