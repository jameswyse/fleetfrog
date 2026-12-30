import { DateTime } from "effect";

import { demoGithubLogin, demoRepositories } from "./demoFleetData.ts";
import { digest } from "./demoWorld.ts";

import type { PullRequest } from "@fleetfrog/protocol/domain/checkout";

export const demoLimitedRepository = "lilypad-hq/api";

export function demoPullRequest(
  path: string,
  { number, branch, draft }: PullRequest,
  readAt: DateTime.Utc,
) {
  const repo = demoRepositories.find(
    ({ remote }) => remote._tag === "Remote" && remote.path.toLowerCase() === path,
  );

  const state = number === 47 ? "CLEAN" : number === 44 ? "UNSTABLE" : "BLOCKED";
  const mine = number === 47 || number === 1279;

  const requested = number === 1284 || number === 44;

  return {
    draft,
    reviewDecision: number === 47 ? "APPROVED" : draft ? null : "REVIEW_REQUIRED",
    mergeStateStatus: draft ? "DRAFT" : state,
    additions: 12 + ((number * 17) % 220),
    deletions: (number * 13) % 41,
    createdAt: DateTime.subtract(readAt, { days: 1 + (number % 5) }),
    updatedAt: DateTime.subtract(readAt, { minutes: number % 43 }),
    author: mine ? demoGithubLogin : "reed",
    authorId: mine ? "visitor" : "reviewer",
    requestedUserIds: requested ? ["visitor"] : [],
    canConfirmMerge: true,
    comments: number % 13,
    reviewers: {
      approved: mine ? ["reed", "fern"] : draft ? [] : ["fern"],
      changesRequested: number === 44 ? ["moss"] : [],
      awaitingReview: requested
        ? [demoGithubLogin]
        : draft || number === 47
          ? []
          : ["lilypad-hq/web"],
      partial: false,
    },
    path,
    branch,
    sha: digest(repo?.key ?? path, "branch", branch, number === 47 ? "1" : "0"),
    checks: draft ? "PENDING" : number === 44 ? "FAILURE" : "SUCCESS",
  };
}
