import { Schema } from "effect";

export const SkillGroup = Schema.Literals(["instructions", "yours", "imported"]);
export type SkillGroup = typeof SkillGroup.Type;

export const SkillFilter = Schema.Literals(["yours", "imported", "updates", "unused", "draft"]);
export type SkillFilter = typeof SkillFilter.Type;

export const SkillSort = Schema.Literals(["fewest", "name", "source"]);
export type SkillSort = typeof SkillSort.Type;
