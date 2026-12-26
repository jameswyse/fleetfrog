import { Schema } from "effect";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { facetOptions, tally } from "../overview/facetFields.ts";
import { chosenDays } from "../sessions/sessionDates.ts";
import { machineName, projectOf } from "../sessions/sessionsView.ts";
import { foldersIn } from "./folders/folderField.ts";
import { hasNamedFolder, outsideFolders, projectGroups } from "./groups/libraryGroups.ts";
import { kinds, LibraryType, typeNames } from "./libraryTypes.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryCounts, LibraryFilter } from "@fleetfrog/protocol/library/libraryItem";

import type { FacetOption } from "../overview/facetFields.ts";
import type { Day } from "../sessions/sessionQueries.ts";
import type { SessionPlaces } from "../sessions/sessionsView.ts";
import type { ProjectGroup } from "./groups/libraryGroups.ts";

export type LibrarySearch = Extract<AppRoute, { _tag: "Library" }>["search"];
type Row = (typeof LibraryCounts.Type)[number];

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

export const isNarrowed = ({
  projects,
  folders,
  machines,
  period,
  from,
  to,
  archived,
}: LibrarySearch) =>
  hasItems(projects) ||
  hasItems(folders) ||
  hasItems(machines) ||
  [period, from, to, archived].some((value) => value !== undefined);

const itemsIn = ({ items }: Row) => items;

export interface LibraryCounted {
  readonly groups: ReadonlyArray<ProjectGroup>;
  readonly hasFolders: boolean;
  readonly found: number | null;
  readonly types: ReadonlyArray<FacetOption<LibraryType>>;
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
    types: LibraryType.literals
      .filter((name) => saved.has(name) || name === type)
      .map((name) => ({
        value: name,
        label: typeNames[name],
        count: rows && (byType.get(name) ?? 0),
      })),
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
