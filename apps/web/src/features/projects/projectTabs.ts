import { Schema, Struct } from "effect";

export const projectTabNames = {
  records: "Records",
  problems: "Problems",
  library: "Library",
  resources: "Resources",
  repositories: "Repos",
  sessions: "Sessions",
  usage: "Usage",
} as const;

export const ProjectTab = Schema.Literals(Struct.keys(projectTabNames));
export type ProjectTab = typeof ProjectTab.Type;
