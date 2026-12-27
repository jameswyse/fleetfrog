import type { DiskUseKind } from "@fleetfrog/protocol/domain/diskUse";

export const diskUseLabels = {
  repositories: "Repositories",
  rebuildable: "Dependencies and build output",
  sessions: "Agent sessions",
  containers: "Containers",
  "package-caches": "Package caches",
  trash: "Trash",
  archive: "Archive",
} satisfies Record<DiskUseKind, string>;
