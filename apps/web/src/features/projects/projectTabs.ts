import { Schema, Struct } from "effect";

export const projectTabNames = {
  records: "Records",
  problems: "Problems",
  repositories: "Repos",
  sessions: "Sessions",
  library: "Library",
  usage: "Usage",
  resources: "Resources",
} as const;

export const ProjectTab = Schema.Literals(Struct.keys(projectTabNames));
export type ProjectTab = typeof ProjectTab.Type;
