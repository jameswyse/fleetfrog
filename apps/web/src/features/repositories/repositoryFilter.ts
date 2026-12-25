import { summariseCheckout } from "@fleetfrog/protocol/domain/checkoutSummary";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";

export type RepositoryFilter = "all" | "changes" | "out-of-sync";

export function repositoryMatches(options: {
  readonly repository: Repository;
  readonly filter: RepositoryFilter;
  readonly query: string;
}): boolean {
  const query = options.query.trim().toLowerCase();

  if (
    query !== "" &&
    ![options.repository.label, options.repository.name].some((name) =>
      name.toLowerCase().includes(query),
    )
  ) {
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
