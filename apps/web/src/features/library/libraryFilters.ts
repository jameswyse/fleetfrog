import { Schema } from "effect";

import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { LibraryFolderPath } from "@fleetfrog/protocol/library/libraryItem";

import {
  choiceFilter,
  dateFilter,
  singleFilter,
  switchFilter,
} from "../overview/filters/pageFilters.ts";
import { SessionPeriod } from "../sessions/sessionDates.ts";
import { projectOf } from "../sessions/sessionsView.ts";
import { outsideFolders } from "./groups/libraryGroups.ts";
import { LibraryType, typeNames } from "./libraryTypes.ts";
import { madeOn } from "./libraryView.ts";

import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";

import type { SessionPlaces } from "../sessions/sessionsView.ts";
import type { LibraryCounted, LibrarySearch } from "./libraryView.ts";

export const LibraryPatch = Schema.Struct({
  type: Schema.optional(LibraryType),
  projects: Schema.optional(Schema.Array(Schema.NullOr(ProjectId))),
  folders: Schema.optional(Schema.Array(Schema.NullOr(LibraryFolderPath))),
  machines: Schema.optional(Schema.Array(Schema.NullOr(MachineId))),
  period: Schema.optional(SessionPeriod),
  from: Schema.optional(CalendarDay),
  to: Schema.optional(CalendarDay),
  archived: Schema.optional(Schema.Literal(true)),
});
export type LibraryPatch = typeof LibraryPatch.Type;

export const noFilters = {
  type: undefined,
  projects: undefined,
  folders: undefined,
  machines: undefined,
  period: undefined,
  from: undefined,
  to: undefined,
  archived: undefined,
} satisfies Record<keyof LibrarySearch, undefined>;

export function libraryFilters<M>(options: {
  readonly search: LibrarySearch;
  readonly counts: LibraryCounted;
  readonly archived: number | null;
  readonly places: SessionPlaces;
  readonly icons: readonly PicturedMachine[];
  readonly project: typeof ProjectId.Type | null;
  readonly onChange: (patch: LibraryPatch) => M;
}) {
  const { search, counts, archived, places, project, onChange } = options;

  return [
    singleFilter({
      id: "type",
      options: counts.types,
      active: search.type,
      label: (type) => typeNames[type],
      onChange: (type) => onChange({ type }),
    }),
    project === null &&
      choiceFilter({
        id: "project",
        picture: (id) => (id === null ? undefined : places.projects.get(id)?.icon),
        options: counts.projects,
        active: search.projects,
        label: (id) => projectOf(places, id).name,
        onChange: (projects) => onChange({ projects, folders: undefined }),
      }),
    choiceFilter({
      id: "folder",
      options: counts.folders,
      active: search.folders,
      label: (folder) => folder ?? outsideFolders,
      onChange: (folders) => onChange({ folders }),
    }),
    choiceFilter({
      id: "machine",
      picture: (id) => options.icons.find((machine) => machine.id === id),
      options: counts.machines,
      active: search.machines,
      label: (id) => madeOn(places, id),
      onChange: (machines) => onChange({ machines }),
    }),
    dateFilter({ id: "saved", periods: SessionPeriod.literals, dates: search, onChange }),
    switchFilter({
      id: "archived",
      on: search.archived === true,
      count: archived,
      onChange: (on) => onChange({ archived: on || undefined }),
    }),
  ];
}
