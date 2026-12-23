import { Schema, Struct } from "effect";

export const projectTabNames = {
  records: "Where it stands",
  problems: "Problems",
  repositories: "Repositories",
  sessions: "Sessions",
  library: "Library",
  usage: "Usage",
  links: "Links",
} as const;

export const ProjectTab = Schema.Literals(Struct.keys(projectTabNames));
export type ProjectTab = typeof ProjectTab.Type;
