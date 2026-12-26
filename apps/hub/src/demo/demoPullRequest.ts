import { demoGithubLogin, demoRepositories } from "./demoFleetData.ts";
import { digest } from "./demoWorld.ts";

import type { PullRequest } from "@fleetfrog/protocol/domain/checkout";

export const demoLimitedRepository = "lilypad-hq/api";

export function demoPullRequest(path: string, { number, branch, draft }: PullRequest) {
  const repo = demoRepositories.find(
    ({ remote }) => remote._tag === "Remote" && remote.path.toLowerCase() === path,
  );

  const mine = number === 47 || number === 1279;

  return {
    author: mine ? demoGithubLogin : "reed",
    authorId: mine ? "visitor" : "reviewer",
    reviewers: number === 1284 || number === 44 ? ["visitor"] : [],
    path,
    branch,
    sha: digest(repo?.key ?? path, "branch", branch, number === 47 ? "1" : "0"),
    checks: draft ? "PENDING" : number === 44 ? "FAILURE" : "SUCCESS",
  };
}
