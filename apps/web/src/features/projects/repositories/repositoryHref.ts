import { AppRoute } from "#/app/routes.ts";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { ProjectRoute } from "../projectSelection.ts";

export function repositoryHref(
  projectId: string,
  options: {
    readonly key: string;
    readonly machine?: MachineId;
    readonly filter?: ProjectRoute["search"]["filter"];
  },
) {
  const { key, machine, filter } = options;

  return AppRoute.Project.href({
    params: { projectId },
    search: {
      tab: "repositories",
      repo: RepositoryKey.make(key),
      ...(machine && { machine }),
      ...(filter && { filter }),
    },
  });
}
