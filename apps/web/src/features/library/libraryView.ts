import { Schema } from "effect";

import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { dateFacets, facetOptions, listOrNothing, tally } from "../overview/facetFields.ts";
import { toggled } from "../overview/overviewMenus.ts";
import { SessionPeriod, chosenDays } from "../sessions/sessionDates.ts";
import { machineName, projectOf } from "../sessions/sessionsView.ts";
import { kinds, LibraryType, typeNames } from "./libraryTypes.ts";

import type { AppRoute } from "#/app/routes.ts";
import type { LibraryCounts, LibraryFilter } from "@fleetfrog/protocol/library/libraryItem";

import type { FacetOption } from "../overview/facetFields.ts";
import type { ActiveFacet } from "../overview/overviewFeedback.ts";
import type { OverviewChoice } from "../overview/overviewSections.ts";
import type { Day } from "../sessions/sessionQueries.ts";
import type { SessionPlaces } from "../sessions/sessionsView.ts";

export type LibrarySearch = Extract<AppRoute, { _tag: "Library" }>["search"];
type Row = (typeof LibraryCounts.Type)[number];

export const FacetPatch = Schema.Struct({
  projects: Schema.optional(Schema.Array(Schema.NullOr(ProjectId))),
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

export function libraryFilter(search: LibrarySearch, day: Day): LibraryFilter {
  const { type, projects, machines, archived } = search;
  const wanted = type === undefined ? undefined : kindsOf(type);

  return {
    ...(hasItems(wanted) && { kinds: wanted }),
    ...(hasItems(projects) && { projects }),
    ...(hasItems(machines) && { machines }),
    ...chosenDays(search, day),
    ...(archived && { archived }),
  };
}

const itemsIn = ({ items }: Row) => items;

export interface LibraryCounted {
  readonly found: number | null;
  readonly types: ReadonlyArray<OverviewChoice<LibraryType>>;
  readonly projects: ReadonlyArray<FacetOption<string | null>>;
  readonly machines: ReadonlyArray<FacetOption<MachineId | null>>;
}

const isMaker = Schema.is(Schema.NullOr(MachineId));

export function describeCounts(
  all: ReadonlyArray<Row> | null,
  search: LibrarySearch,
  places: SessionPlaces,
  within: typeof ProjectId.Type | null,
): LibraryCounted {
  const rows = within === null ? all : (all?.filter(({ project }) => project === within) ?? null);

  const { type } = search;
  const projects: ReadonlyArray<string | null> = search.projects ?? [];
  const machines: ReadonlyArray<string | null> = search.machines ?? [];

  const passes = {
    type: ({ kind }: Row) => type === undefined || kinds[kind].type === type,
    projects: ({ project }: Row) => projects.length === 0 || projects.includes(project),
    machines: ({ machine }: Row) => machines.length === 0 || machines.includes(machine),
  };

  const kept = (...facets: ReadonlyArray<keyof typeof passes>) =>
    rows?.filter((row) => facets.every((facet) => passes[facet](row))) ?? [];

  const total = (counted: ReadonlyArray<Row>) =>
    rows && counted.reduce((sum, { items }) => sum + items, 0);

  const byType = tally(kept("projects", "machines"), ({ kind }) => kinds[kind].type, itemsIn);
  const byProject = tally(kept("type", "machines"), ({ project }) => project, itemsIn);
  const byMachine = tally(kept("type", "projects"), ({ machine }) => machine, itemsIn);
  const saved = new Set(rows?.map(({ kind }) => kinds[kind].type));

  return {
    found: total(kept("type", "projects", "machines")),
    types: [
      { selection: null, label: "All", count: total(kept("projects", "machines")) },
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
  const { projects = [], machines = [] } = search;
  const facet = (id: string, label: string, patch: FacetPatch) => ({ id, label, patch });

  return [
    ...projects.map((id) =>
      facet(`project-${id}`, projectOf(places, id).name, {
        projects: listOrNothing(toggled(projects, id, false)),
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
