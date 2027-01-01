import { Schema } from "effect";

import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { LibraryMaker } from "@fleetfrog/protocol/library/libraryEntries";
import { LibraryFolderPath } from "@fleetfrog/protocol/library/libraryItem";

import {
  choiceFilter,
  dateFilter,
  linkedChoices,
  singleFilter,
  switchFilter,
} from "../overview/filters/pageFilters.ts";
import { SessionPeriod } from "../sessions/sessionDates.ts";
import { machineName, projectOf } from "../sessions/sessionsView.ts";
import { LibraryType, typeNames } from "./libraryTypes.ts";

import type { SessionPlaces } from "../sessions/sessionsView.ts";
import type { LibrarySearch } from "./libraryView.ts";

export const LibraryPatch = Schema.Struct({
  authors: Schema.optional(Schema.Array(LibraryMaker)),
  pinned: Schema.optional(Schema.Literal(true)),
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
  authors: undefined,
  pinned: undefined,
  type: undefined,
  projects: undefined,
  folders: undefined,
  machines: undefined,
  period: undefined,
  from: undefined,
  to: undefined,
  archived: undefined,
} satisfies Record<Exclude<keyof LibrarySearch, "browse" | "directory">, undefined>;

export function libraryFilters<M>({
  search,
  authors,
  places,
  project,
  trash = false,
  onChange,
}: {
  readonly search: LibrarySearch;
  readonly authors: readonly LibraryMaker[];
  readonly places: SessionPlaces;
  readonly project: string | null;
  readonly trash?: boolean;
  readonly onChange: (patch: LibraryPatch) => M;
}) {
  const key = (maker: LibraryMaker) => JSON.stringify(maker);

  const makers = new Map(
    [...authors, ...(search.authors ?? [])].map((maker) => [key(maker), maker]),
  );

  const label = (id: string) => {
    const maker = makers.get(id);

    return !maker || maker.kind === "person"
      ? "You"
      : maker.kind === "client"
        ? maker.label
        : [maker.app, maker.model, !maker.confirmed && "(reported)"].filter(Boolean).join(" ");
  };

  const byType = singleFilter({
    id: "type",
    options: LibraryType.literals.map((value) => ({
      value,
      label: typeNames[value],
      count: null,
    })),
    active: search.type,
    label: (type) => typeNames[type],
    onChange: (type) => onChange({ type }),
  });

  const byProject =
    project === null &&
    choiceFilter({
      id: "project",
      picture: (id) => (id === null ? undefined : places.projects.get(id)?.icon),
      options: [null, ...places.projects.keys()].map((value) => ({
        value,
        label: projectOf(places, value).name,
        count: null,
      })),
      active: search.projects,
      label: (id) => projectOf(places, id).name,
      onChange: (projects) => onChange({ projects }),
    });

  if (trash) {
    return [byType, byProject];
  }

  return [
    choiceFilter({
      id: "author",
      options: [...makers.keys()].map((value) => ({ value, label: label(value), count: null })),
      active: search.authors?.map(key),
      label,
      onChange: (ids) => onChange({ authors: ids?.flatMap((id) => makers.get(id) ?? []) }),
    }),
    byType,
    switchFilter({
      id: "pinned",
      on: Boolean(search.pinned),
      count: null,
      onChange: (on) => onChange({ pinned: on || undefined }),
    }),
    byProject,
    linkedChoices({
      id: "folder",
      active: search.folders,
      label: (folder) => folder ?? "No project subfolder",
      onChange: (folders) => onChange({ folders }),
    }),
    linkedChoices({
      id: "machine",
      active: search.machines,
      label: (id) => (id === null ? "No machine" : machineName(places, id)),
      onChange: (machines) => onChange({ machines }),
    }),
    dateFilter({ id: "saved", periods: SessionPeriod.literals, dates: search, onChange }),
  ];
}
