import { Schema } from "effect";

import { listOrNothing } from "../overview/facetFields.ts";
import { choiceFilter, groupFilter, switchFilter } from "../overview/filters/pageFilters.ts";
import { toggled } from "../overview/overviewMenus.ts";
import { ChosenGroup } from "../overview/overviewSections.ts";
import { MachineFilter } from "./fleetView.ts";

import type { GroupChoice, GroupSelection } from "../overview/overviewSections.ts";

export const FleetPatch = Schema.Struct({
  group: Schema.optional(ChosenGroup),
  filters: Schema.optional(Schema.Array(MachineFilter)),
});
export type FleetPatch = typeof FleetPatch.Type;

export const noFilters = {
  group: undefined,
  filters: undefined,
} satisfies Record<keyof FleetPatch, undefined>;

const connectionLabels = { online: "Online", offline: "Offline" };
const connections = ["online", "offline"] as const;

export function fleetFilters<M>(options: {
  readonly several: boolean;
  readonly groups: ReadonlyArray<GroupChoice>;
  readonly selection: GroupSelection;
  readonly active: ReadonlyArray<MachineFilter>;
  readonly count: (filter: MachineFilter) => number;
  readonly onChange: (patch: FleetPatch) => M;
}) {
  const { several, groups, selection, active, count, onChange } = options;

  const filtered = (filters: ReadonlyArray<MachineFilter>) =>
    onChange({ filters: listOrNothing(filters) });

  return [
    several &&
      switchFilter({
        id: "attention",
        on: active.includes("attention"),
        count: count("attention"),
        onChange: (on) => filtered(toggled(active, "attention", on)),
      }),
    groupFilter({
      choices: groups,
      selection,
      onChange: (group) => onChange({ group }),
    }),
    several &&
      choiceFilter({
        id: "connection",
        options: connections.map((value) => ({
          value,
          label: connectionLabels[value],
          count: count(value),
        })),
        active: active.filter((filter) => filter !== "attention"),
        label: (value) => connectionLabels[value],
        onChange: (next = []) =>
          filtered([...next, ...active.filter((filter) => filter === "attention")]),
      }),
  ];
}
