import { Schema } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { FilePath, FolderPath, HistoryTool, ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import {
  checkFacet,
  dateFacet,
  dateFacets,
  listOrNothing,
  searchFacet,
  textFacet,
} from "../overview/facetFields.ts";
import { FilterMenu, toggled } from "../overview/overviewMenus.ts";
import { ChosenGroup } from "../overview/overviewSections.ts";
import { SessionPeriod } from "./sessionDates.ts";
import { filterCount, machineName, projectOf } from "./sessionsView.ts";

import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ActiveFacet } from "../overview/overviewFeedback.ts";
import type { SessionCounted, SessionPlaces, SessionSearch } from "./sessionsView.ts";

const isFilePath = Schema.is(FilePath);

export const TypedPath = Schema.Struct({
  typed: Schema.NullOr(Schema.String),
  refused: Schema.Boolean,
});

export const noPath: typeof TypedPath.Type = { typed: null, refused: false };

export function editedFilter(typed: string): Pick<FacetPatch, "edited"> | null {
  const edited = typed.trim();

  return edited === "" ? { edited: undefined } : isFilePath(edited) ? { edited } : null;
}

const longestPath = 3;

function endOf(path: string) {
  const parts = path.split("/");

  return parts.length > longestPath ? `…/${parts.slice(-2).join("/")}` : path;
}

type SessionFacets = Omit<SessionSearch, "group">;

export const noFacets = {
  projects: undefined,
  machines: undefined,
  agents: undefined,
  period: undefined,
  from: undefined,
  to: undefined,
  edited: undefined,
  folder: undefined,
} satisfies Record<keyof SessionFacets, undefined>;

export const FacetPatch = Schema.Struct({
  projects: Schema.optional(Schema.Array(Schema.NullOr(ProjectId))),
  machines: Schema.optional(Schema.Array(MachineId)),
  agents: Schema.optional(Schema.Array(HistoryTool)),
  period: Schema.optional(SessionPeriod),
  from: Schema.optional(CalendarDay),
  to: Schema.optional(CalendarDay),
  edited: Schema.optional(FilePath),
  folder: Schema.optional(FolderPath),
});
export type FacetPatch = typeof FacetPatch.Type;

export const SessionsPatch = Schema.Struct({
  ...FacetPatch.fields,
  group: Schema.optional(ChosenGroup),
});

export function sessionFilterMenu<M>(
  h: Html.H<M>,
  options: {
    readonly search: SessionSearch;
    readonly counts: SessionCounted;
    readonly open: boolean;
    readonly find: string;
    readonly path: typeof TypedPath.Type;
    readonly triggerRef: Renderer.Ref<HTMLButtonElement>;
    readonly onOpenChange: (open: boolean) => M;
    readonly onFind: (find: string) => M;
    readonly onTypePath: (path: string) => M;
    readonly onEnterPath: (path: string) => M;
    readonly onChange: (patch: FacetPatch) => M;
  },
) {
  const { search, counts, open, find, path, triggerRef } = options;
  const { onOpenChange, onFind, onTypePath, onEnterPath, onChange } = options;

  return FilterMenu(h, {
    active: filterCount(search),
    triggerRef,
    open,
    onOpenChange,
    onClear: onChange(noFacets),
    content: [
      dateFacet(h, { id: "sessions-period", legend: "Active", dates: search, onChange }),
      textFacet(h, {
        id: "sessions-edited",
        legend: "Edited file",
        example: "src/index.ts",
        value: path.typed ?? search.edited ?? "",
        error: path.refused ? "Enter a file name, or a path that ends with one." : null,
        onType: onTypePath,
        onEnter: onEnterPath,
      }),
      searchFacet(h, {
        noun: "project",
        legend: "Projects",
        options: counts.projects,
        active: search.projects,
        find,
        onFind,
        onChange: (projects) => onChange({ projects }),
      }),
      checkFacet(h, {
        legend: "Machines",
        options: counts.machines,
        active: search.machines,
        onChange: (machines) => onChange({ machines }),
      }),
      checkFacet(h, {
        legend: "Providers",
        options: counts.agents,
        active: search.agents,
        onChange: (agents) => onChange({ agents }),
      }),
    ],
  });
}

export function activeFacets(
  search: SessionSearch,
  places: SessionPlaces,
): ReadonlyArray<ActiveFacet<FacetPatch>> {
  const { projects = [], machines = [], agents = [], edited, folder } = search;

  const facet = (id: string, label: string, patch: FacetPatch) => ({ id, label, patch });

  return [
    ...projects.map((id) =>
      facet(id ?? "none", projectOf(places, id).name, {
        projects: listOrNothing(toggled(projects, id, false)),
      }),
    ),
    ...machines.map((id) =>
      facet(id, machineName(places, id), {
        machines: listOrNothing(toggled(machines, id, false)),
      }),
    ),
    ...agents.map((tool) =>
      facet(tool, agentNames[tool], { agents: listOrNothing(toggled(agents, tool, false)) }),
    ),
    ...(edited === undefined
      ? []
      : [facet("edited", `Edited ${endOf(edited)}`, { edited: undefined })]),
    ...(folder === undefined
      ? []
      : [facet("folder", `Folder ${endOf(folder)}`, { folder: undefined })]),
    ...dateFacets(search),
  ];
}
