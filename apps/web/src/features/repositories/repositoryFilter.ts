import { summariseCheckout } from "@fleetfrog/protocol/domain/checkoutSummary";

import { formerNames } from "./renamedRepositories.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

export type RepositoryFilter = "all" | "changes" | "out-of-sync";

export function repositoryMatches(options: {
  readonly repository: Repository;
  readonly filter: RepositoryFilter | "hidden";
  readonly hidden?: ReadonlySet<RepositoryKey>;
  readonly query: string;
}): boolean {
  const query = options.query.trim().toLowerCase();

  if (
    query !== "" &&
    ![
      options.repository.label,
      options.repository.name,
      ...formerNames(options.repository, "path"),
    ].some((name) => name.toLowerCase().includes(query))
  ) {
    return false;
  }

  const hidden = options.hidden?.has(options.repository.key) ?? false;

  if (options.filter === "hidden") {
    return hidden;
  }

  if (hidden && !query) {
    return false;
  }

  if (options.filter === "all") {
    return true;
  }

  return options.repository.checkouts.some(({ checkout }) => {
    const summary = summariseCheckout(checkout);

    if (summary._tag === "Unreadable") {
      return true;
    }

    return options.filter === "changes" ? summary.hasChanges : summary.outOfSync;
  });
}
