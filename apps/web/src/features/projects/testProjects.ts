import { orchard } from "../sessions/testSessions.ts";

import type { ProjectProblem, ProjectRecord } from "@fleetfrog/protocol/projects";

export const projectId = "f036d74d-b741-4c46-a7ea-cf941322049a";
export const other = "f036d74d-9bad-4101-9980-137910dc4934";

export const snapshot = {
  directory: { revision: 0, groups: [], appearances: [] },
  projects: [other, projectId].map((id) => ({
    projectId: id,
    name: "Orchard",
    revision: 1,
    links: [],
    references: [],
  })),
  machines: [],
  repositories: [],
};

export const testRecord = (title: string, changes: Partial<ProjectRecord> = {}): ProjectRecord => ({
  projectId: orchard,
  recordId: crypto.randomUUID(),
  kind: "decision",
  title,
  explanation: null,
  source: null,
  recordedBy: null,
  recordedAt: "2026-01-01T00:00:00Z",
  confirmedAt: null,
  replacedBy: null,
  library: null,
  ...changes,
});

export const testProblem = (
  title: string,
  changes: Partial<ProjectProblem> = {},
): ProjectProblem => ({
  problemId: crypto.randomUUID(),
  title,
  workaround: "Run it twice",
  cost: null,
  status: "open",
  cameBack: false,
  reports: 1,
  reportedAt: "2026-09-01T00:00:00.000Z",
  reportedBy: null,
  source: null,
  closing: null,
  ...changes,
});
