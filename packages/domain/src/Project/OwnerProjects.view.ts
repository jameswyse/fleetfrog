import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import { Project, evolveProject } from "./Project.aggregate.ts";
import { SavedProject } from "./SavedProject.ts";

export class OwnerProjects extends Domain.View("OwnerProjects", {
  version: 2,
  from: [Project],
  key: Schema.String,
  keyOf: { Project: ({ event }) => event.owner },
  state: Schema.Array(SavedProject),
  initial: [],
  evolve: {
    Project: (projects, event, { envelope }) => {
      const current = projects.find((p) => p.projectId === event.projectId);
      const next = evolveProject(current ?? null, event, envelope);
      const rest = projects.filter((p) => p !== current);

      return next && next !== "deleted" ? [...rest, next] : rest;
    },
  },
}) {}
