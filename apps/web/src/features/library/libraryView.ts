import { Schema } from "effect";

import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import { LibraryFolder } from "@fleetfrog/protocol/library/libraryItem";

import { dateFacets, facetOptions, listOrNothing, tally } from "../overview/facetFields.ts";
import { toggled } from "../overview/overviewMenus.ts";
import { SessionPeriod, chosenDays } from "../sessions/sessionDates.ts";
import { machineName, projectOf } from "../sessions/sessionsView.ts";
import { foldersIn } from "./folders/folderField.ts";
import { hasNamedFolder, outsideFolders, projectGroups } from "./groups/libraryGroups.ts";
import { kinds, LibraryType, typeNames } from "./libraryTypes.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { LibraryCounts, LibraryFilter } from "@fleetfrog/protocol/library/libraryItem";

import type { FacetOption } from "../overview/facetFields.ts";
import type { ActiveFacet } from "../overview/overviewFeedback.ts";
import type { OverviewChoice } from "../overview/overviewSections.ts";
import type { Day } from "../sessions/sessionQueries.ts";
import type { SessionPlaces } from "../sessions/sessionsView.ts";
import type { ProjectGroup } from "./groups/libraryGroups.ts";

export type LibrarySearch = Extract<AppRoute, { _tag: "Library" }>["search"];
type Row = (typeof LibraryCounts.Type)[number];

export const FacetPatch = Schema.Struct({
  projects: Schema.optional(Schema.Array(Schema.NullOr(ProjectId))),
  folders: Schema.optional(Schema.Array(Schema.NullOr(LibraryFolder))),
  machines: Schema.optional(Schema.Array(Schema.NullOr(MachineId))),
  period: Schema.optional(SessionPeriod),
  from: Schema.optional(CalendarDay),
  to: Schema.optional(CalendarDay),
  archived: Schema.optional(Schema.Literal(true)),
});
export type FacetPatch = typeof FacetPatch.Type;

export const LibraryPatch = Schema.Struct({
  ...FacetPatch.fields,
  type: Schema.optional(LibraryType),
});

export const noFacets = {
  projects: undefined,
  folders: undefined,
  machines: undefined,
  period: undefined,
  from: undefined,
  to: undefined,
  archived: undefined,
} satisfies Record<keyof FacetPatch, undefined>;

export const addedByHand = "Saved manually";
const unknownMachine = "Unknown";

export function madeOn(places: SessionPlaces, machine: string | null) {
  return machine === null ? unknownMachine : machineName(places, machine);
}

const kindsOf = (type: LibraryType) =>
  LibraryKind.literals.filter((kind) => kinds[kind].type === type);

const hasItems = <Item>(
  items: ReadonlyArray<Item> | undefined,
): items is readonly [Item, ...Item[]] => items !== undefined && items.length > 0;

export function chosenKinds(type: LibraryType | undefined): LibraryFilter["kinds"] {
  const wanted = type && kindsOf(type);

  return hasItems(wanted) ? wanted : undefined;
}

export function libraryFilter(search: LibrarySearch, day: Day): LibraryFilter {
  const { type, projects, folders, machines, archived } = search;
  const wanted = chosenKinds(type);

  return {
    ...(wanted && { kinds: wanted }),
    ...(hasItems(projects) && { projects }),
    ...(hasItems(folders) && { folders }),
    ...(hasItems(machines) && { machines }),
    ...chosenDays(search, day),
    ...(archived && { archived }),
  };
}

const itemsIn = ({ items }: Row) => items;

export interface LibraryCounted {
  readonly groups: ReadonlyArray<ProjectGroup>;
  readonly hasFolders: boolean;
  readonly found: number | null;
  readonly types: ReadonlyArray<OverviewChoice<LibraryType>>;
  readonly projects: ReadonlyArray<FacetOption<string | null>>;
  readonly folders: ReadonlyArray<FacetOption<string | null>>;
  readonly machines: ReadonlyArray<FacetOption<MachineId | null>>;
}

export const onlyProject = (
  { projects }: Pick<LibrarySearch, "projects">,
  within: typeof ProjectId.Type | null,
) => within ?? (projects?.length === 1 ? projects[0] : undefined);

const isMaker = Schema.is(Schema.NullOr(MachineId));

function narrowed(
  all: ReadonlyArray<Row> | null,
  search: LibrarySearch,
  within: typeof ProjectId.Type | null,
) {
  const { type } = search;
  const projects: ReadonlyArray<string | null> = search.projects ?? [];
  const folders = search.folders ?? [];
  const machines: ReadonlyArray<string | null> = search.machines ?? [];

  const asChosen = (folder: string | null) =>
    folders.find((chosen) => chosen?.toLowerCase() === folder?.toLowerCase()) ?? folder;

  const rows =
    all
      ?.filter(({ project }) => within === null || project === within)
      .map((row) => ({ ...row, folder: asChosen(row.folder) })) ?? null;

  const passes = {
    type: ({ kind }: Row) => type === undefined || kinds[kind].type === type,
    projects: ({ project }: Row) => projects.length === 0 || projects.includes(project),
    folders: ({ folder }: Row) => folders.length === 0 || folders.includes(folder),
    machines: ({ machine }: Row) => machines.length === 0 || machines.includes(machine),
  };

  const kept = (...facets: ReadonlyArray<keyof typeof passes>) =>
    rows?.filter((row) => facets.every((facet) => passes[facet](row))) ?? [];

  return {
    rows,
    projects,
    folders,
    machines,
    kept,
    found: kept("type", "projects", "folders", "machines"),
  };
}

export const foundRows = (
  all: ReadonlyArray<Row> | null,
  search: LibrarySearch,
  within: typeof ProjectId.Type | null,
) => narrowed(all, search, within).found;

export function describeCounts(
  all: ReadonlyArray<Row> | null,
  search: LibrarySearch,
  places: SessionPlaces,
  within: typeof ProjectId.Type | null,
): LibraryCounted {
  const { rows, projects, folders, machines, kept, found } = narrowed(all, search, within);
  const { type } = search;

  const total = (counted: ReadonlyArray<Row>) =>
    rows && counted.reduce((sum, { items }) => sum + items, 0);

  const byType = tally(
    kept("projects", "folders", "machines"),
    ({ kind }) => kinds[kind].type,
    itemsIn,
  );

  const byProject = tally(kept("type", "machines"), ({ project }) => project, itemsIn);
  const byFolder = tally(kept("type", "projects", "machines"), ({ folder }) => folder, itemsIn);
  const byMachine = tally(kept("type", "projects", "folders"), ({ machine }) => machine, itemsIn);
  const used = foldersIn(rows, onlyProject(search, within) ?? null);
  const saved = new Set(rows?.map(({ kind }) => kinds[kind].type));

  return {
    groups: projectGroups(found),
    hasFolders: hasNamedFolder(found),
    found: total(found),
    types: [
      { selection: null, label: "All", count: total(kept("projects", "folders", "machines")) },
      ...LibraryType.literals
        .filter((name) => saved.has(name) || name === type)
        .map((name) => ({
          selection: name,
          label: typeNames[name],
          count: rows && (byType.get(name) ?? 0),
        })),
    ],
    projects:
      within !== null
        ? []
        : facetOptions(
            rows && byProject,
            [...(rows ?? []).map(({ project }) => project), ...projects],
            (id) => projectOf(places, id).name,
          ),
    folders:
      used.length === 0 && folders.length === 0
        ? []
        : facetOptions(
            rows && byFolder,
            [null, ...used, ...folders],
            (folder) => folder ?? outsideFolders,
          ).toSorted((left, right) => Number(left.value === null) - Number(right.value === null)),
    machines: facetOptions(
      rows && byMachine,
      [...(rows ?? []).map(({ machine }) => machine), ...machines].filter(isMaker),
      (id) => madeOn(places, id),
    ),
  };
}

export function activeFacets(
  search: LibrarySearch,
  places: SessionPlaces,
): ReadonlyArray<ActiveFacet<FacetPatch>> {
  const { projects = [], folders = [], machines = [] } = search;
  const facet = (id: string, label: string, patch: FacetPatch) => ({ id, label, patch });

  return [
    ...projects.map((id) =>
      facet(`project-${id}`, projectOf(places, id).name, {
        projects: listOrNothing(toggled(projects, id, false)),
        folders: undefined,
      }),
    ),
    ...folders.map((folder) =>
      facet(`folder-${folder ?? ""}`, folder ?? outsideFolders, {
        folders: listOrNothing(toggled(folders, folder, false)),
      }),
    ),
    ...machines.map((id) =>
      facet(`machine-${id}`, madeOn(places, id), {
        machines: listOrNothing(toggled(machines, id, false)),
      }),
    ),
    ...dateFacets(search),
    ...(search.archived ? [facet("archived", "Archived", { archived: undefined })] : []),
  ];
}
