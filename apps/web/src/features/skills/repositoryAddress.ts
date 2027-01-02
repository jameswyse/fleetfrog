import { Schema } from "effect";

import { GithubPath } from "@fleetfrog/protocol/domain/github";

const isPath = Schema.is(GithubPath);

export function repositoryFrom(typed: string) {
  const [owner, name] = typed
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//iu, "")
    .replace(/^git@github\.com:/iu, "")
    .split(/[/?#]/u);

  const path = `${owner}/${(name ?? "").replace(/\.git$/iu, "")}`;

  return isPath(path) ? path : null;
}
