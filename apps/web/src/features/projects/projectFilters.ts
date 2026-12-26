import { Schema } from "effect";

import { choiceFilter, groupFilter } from "../overview/filters/pageFilters.ts";
import { ChosenGroup } from "../overview/overviewSections.ts";
import { ProjectFilter } from "./projectsView.ts";

import type { GroupChoice, GroupSelection } from "../overview/overviewSections.ts";

export const ProjectsPatch = Schema.Struct({
  group: Schema.optional(ChosenGroup),
  filters: Schema.optional(Schema.Array(ProjectFilter)),
});
export type ProjectsPatch = typeof ProjectsPatch.Type;

export const noFilters = {
  group: undefined,
  filters: undefined,
} satisfies Record<keyof ProjectsPatch, undefined>;

const conditionLabels = {
  openProblems: "Open problems",
  uncommitted: "Uncommitted changes",
  toPush: "Commits to push",
  toPull: "Commits to pull",
  problems: "Repo problems",
} satisfies Record<ProjectFilter, string>;

export function projectFilters<M>(options: {
  readonly several: boolean;
  readonly groups: ReadonlyArray<GroupChoice>;
  readonly selection: GroupSelection;
  readonly active: ReadonlyArray<ProjectFilter>;
  readonly count: (filter: ProjectFilter) => number | null;
  readonly onChange: (patch: ProjectsPatch) => M;
}) {
  const { several, groups, selection, active, count, onChange } = options;

  return [
    groupFilter({
      choices: groups,
      selection,
      onChange: (group) => onChange({ group }),
    }),
    several &&
      choiceFilter({
        id: "condition",
        options: ProjectFilter.literals.map((value) => ({
          value,
          label: conditionLabels[value],
          count: count(value),
        })),
        active,
        label: (value) => conditionLabels[value],
        onChange: (filters) => onChange({ filters }),
      }),
  ];
}
