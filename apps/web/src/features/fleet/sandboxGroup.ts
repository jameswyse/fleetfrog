import { FleetColumn } from "@fleetfrog/protocol/domain/preferences";

import { withBuiltInGroup } from "../groups/builtInGroup.ts";
import { ungrouped, type GroupChoice } from "../overview/overviewSections.ts";

import type { BoatStatus } from "@fleetfrog/protocol/domain/boat";

import type { Group } from "../groups/groupCommands.ts";
import type { FleetSection } from "./fleetView.ts";

type Before = BoatStatus["before"];

export const sandboxGroup: Group = {
  id: "b0a7b0a7-0000-4000-8000-000000000000",
  name: "Cloud sandboxes",
  color: "violet",
  icon: "box",
};

export function splitArrangement(groupIds: ReadonlyArray<string>) {
  const index = groupIds.indexOf(sandboxGroup.id);

  return index === -1
    ? { machineGroupIds: groupIds, sandboxes: null }
    : {
        machineGroupIds: groupIds.toSpliced(index, 1),
        sandboxes: { before: groupIds[index + 1] ?? null },
      };
}

function indexAmong(
  shown: ReadonlyArray<string | null>,
  groups: ReadonlyArray<Group>,
  before: Before,
) {
  const arranged = withBuiltInGroup(groups, { group: sandboxGroup, before }).map(({ id }) => id);
  const later = arranged.slice(arranged.indexOf(sandboxGroup.id) + 1);

  const index =
    later.length === 0
      ? -1
      : shown.findIndex((id) => id !== null && (id === ungrouped || later.includes(id)));

  return index === -1 ? shown.length : index;
}

export const sandboxesIndex = (
  sections: ReadonlyArray<FleetSection>,
  groups: ReadonlyArray<Group>,
  before: Before,
) =>
  indexAmong(
    sections.map(({ group }) => group?.id ?? ungrouped),
    groups,
    before,
  );

export function choicesWithSandboxes(
  choices: ReadonlyArray<GroupChoice>,
  {
    groups,
    before,
    machines,
    awake,
  }: {
    readonly groups: ReadonlyArray<Group>;
    readonly before: Before;
    readonly machines: number;
    readonly awake: number;
  },
): ReadonlyArray<GroupChoice> {
  const others =
    choices.length > 0
      ? choices
      : [
          { selection: null, label: "All", count: machines },
          { selection: ungrouped, label: "Machines", count: machines },
        ];

  const index = indexAmong(
    others.map(({ selection }) => selection),
    groups,
    before,
  );

  return others.toSpliced(index, 0, {
    selection: sandboxGroup.id,
    label: sandboxGroup.name,
    count: awake,
  });
}

export const sandboxColumns = (
  hidden: ReadonlyArray<FleetColumn>,
  offered: ReadonlyArray<{ readonly column: FleetColumn }>,
) =>
  FleetColumn.literals.filter(
    (column) =>
      !hidden.includes(column) &&
      (column !== "repositories" || offered.some((other) => other.column === column)),
  );

export const isActive = ({ reading, failure }: BoatStatus) =>
  failure !== null || (reading !== null && reading.awake.length + reading.ended.length > 0);

export const describeAwake = (awake: number) => (awake === 0 ? "None awake" : `${awake} awake`);

export function searchedSandboxes<S extends { readonly name: string }>(
  sandboxes: ReadonlyArray<S>,
  search: string,
) {
  const words = search.trim().toLowerCase();

  return sandboxes.filter(({ name }) => name.toLowerCase().includes(words));
}
