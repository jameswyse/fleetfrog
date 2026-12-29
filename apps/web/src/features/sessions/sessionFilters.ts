import { Schema } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { FilePath, FolderPath, HistoryTool, ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { endOf } from "../overview/filters/filterFields.ts";
import {
  choiceFilter,
  dateFilter,
  fileFilter,
  groupFilter,
  linkedFilter,
} from "../overview/filters/pageFilters.ts";
import { ChosenGroup } from "../overview/overviewSections.ts";
import { SessionPeriod } from "./sessionDates.ts";
import { machineName, projectOf, shownGroup } from "./sessionsView.ts";

import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";

import type { SessionCounted, SessionPlaces, SessionSearch } from "./sessionsView.ts";

export const SessionsPatch = Schema.Struct({
  group: Schema.optional(ChosenGroup),
  projects: Schema.optional(Schema.Array(Schema.NullOr(ProjectId))),
  machines: Schema.optional(Schema.Array(MachineId)),
  agents: Schema.optional(Schema.Array(HistoryTool)),
  period: Schema.optional(SessionPeriod),
  from: Schema.optional(CalendarDay),
  to: Schema.optional(CalendarDay),
  edited: Schema.optional(FilePath),
  folder: Schema.optional(FolderPath),
  repository: Schema.optional(RepositoryKey),
});
export type SessionsPatch = typeof SessionsPatch.Type;

export const noFilters = {
  group: undefined,
  projects: undefined,
  machines: undefined,
  agents: undefined,
  period: undefined,
  from: undefined,
  to: undefined,
  edited: undefined,
  folder: undefined,
  repository: undefined,
} satisfies Record<keyof SessionSearch, undefined>;

export function sessionFilters<M>(options: {
  readonly search: SessionSearch;
  readonly counts: SessionCounted;
  readonly places: SessionPlaces;
  readonly icons: readonly PicturedMachine[];
  readonly project: typeof ProjectId.Type | null;
  readonly onChange: (patch: SessionsPatch) => M;
}) {
  const { search, counts, places, project, onChange } = options;

  const repository = search.repository?.startsWith("root:")
    ? `Local (${search.repository.slice(5, 12)})`
    : search.repository?.replace(/^remote:/u, "");

  return [
    project === null &&
      groupFilter({
        choices: counts.groups,
        selection: shownGroup(search, places),
        onChange: (group) => onChange({ group }),
      }),
    choiceFilter({
      id: "provider",
      options: counts.agents,
      active: search.agents,
      label: (tool) => agentNames[tool],
      onChange: (agents) => onChange({ agents }),
    }),
    choiceFilter({
      id: "machine",
      picture: (id) => options.icons.find((machine) => machine.id === id),
      options: counts.machines,
      active: search.machines,
      label: (id) => machineName(places, id),
      onChange: (machines) => onChange({ machines }),
    }),
    project === null &&
      choiceFilter({
        id: "project",
        picture: (id) => (id === null ? undefined : places.projects.get(id)?.icon),
        options: counts.projects,
        active: search.projects,
        label: (id) => projectOf(places, id).name,
        onChange: (projects) => onChange({ projects }),
      }),
    dateFilter({ id: "active", periods: SessionPeriod.literals, dates: search, onChange }),
    fileFilter({
      id: "file",
      path: search.edited,
      onChange: (edited) => onChange({ edited }),
    }),
    search.folder !== undefined &&
      linkedFilter({
        id: "folder",
        label: `Folder ${endOf(search.folder)}`,
        name: `Folder ${search.folder}`,
        onRemove: onChange({ folder: undefined }),
      }),
    repository !== undefined &&
      linkedFilter({
        id: "repository",
        label: `Repo ${repository.split("/").slice(-2).join("/")}`,
        name: `Repository ${repository}`,
        onRemove: onChange({ repository: undefined }),
      }),
  ];
}
