import { Page, type Snapshot } from "./directoryModel.ts";

import type { Project } from "@fleetfrog/protocol/projects";

export function detailsPage(snapshot: Snapshot, project: Project) {
  const appearance = snapshot.directory.appearances.find((a) => a.projectId === project.projectId);

  return Page.Details({
    revision: project.revision,
    originalName: project.name,
    appearanceRevision: appearance?.revision ?? 0,
    originalAppearance: { icon: appearance?.icon ?? null, groupId: appearance?.groupId ?? null },
  });
}
