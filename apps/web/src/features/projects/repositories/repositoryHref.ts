import { AppRoute } from "#/app/routes.ts";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { ProjectRoute } from "../projectSelection.ts";

export function repositoryHref(
  projectId: string,
  options: {
    readonly key: string;
    readonly machine?: MachineId;
  } & Pick<ProjectRoute["search"], "filter" | "q" | "repoSort">,
) {
  const { key, ...search } = options;

  return AppRoute.Project.href({
    params: { projectId },
    search: {
      tab: "repositories",
      repo: RepositoryKey.make(key),
      ...search,
    },
  });
}
