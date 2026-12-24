import { AppRoute } from "#/app/routes.ts";

import type { Html } from "effect/ui/html";

import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { RepositoryFleet } from "../repositoryFleet.ts";

export function missingRepository<M>(
  h: Html.H<M>,
  options: {
    readonly fleet: RepositoryFleet;
    readonly repository: RepositoryKey;
    readonly admin: boolean;
  },
) {
  const { fleet, repository, admin } = options;
  const archived = fleet.archive.some(({ key }) => key === repository);

  return {
    title: archived ? "Repository archived" : "Repository not found",
    reason: h.p
      .class("text-sm text-ink-muted")
      .children(
        archived
          ? [
              "Every checkout of it is in the Archive folder.",
              admin &&
                h.a
                  .attr("href", AppRoute.Archive.href())
                  .class("text-accent-text underline-offset-2 hover:underline")
                  .children(" See the archive"),
            ]
          : admin
            ? "No machine has it any more, or it was matched with another repository."
            : "It may have been archived, removed or matched with another repository.",
      ),
  };
}
