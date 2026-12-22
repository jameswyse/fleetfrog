import { Schema } from "effect";

import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { dateFacets, listOrNothing } from "../overview/facetFields.ts";
import { toggled } from "../overview/overviewMenus.ts";
import { SessionPeriod, startedBetween } from "../sessions/sessionDates.ts";
import { byLabel, machineName, projectOf } from "../sessions/sessionsView.ts";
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
});
export type FacetPatch = typeof FacetPatch.Type;

export const noFacets = {
  projects: undefined,
  machines: undefined,
  period: undefined,
  from: undefined,
  to: undefined,
} satisfies Record<keyof FacetPatch, undefined>;

export const addedByHand = "Added by hand";
const noMachine = "No machine";

export function madeOn(places: SessionPlaces, machine: string | null) {
  return machine === null ? noMachine : machineName(places, machine);
}

const kindsOf = (type: LibraryType) =>
  LibraryKind.literals.filter((kind) => kinds[kind].type === type);

const hasItems = <Item>(
  items: ReadonlyArray<Item> | undefined,
): items is readonly [Item, ...Item[]] => items !== undefined && items.length > 0;

export function libraryFilter(search: LibrarySearch, day: Day): LibraryFilter {
  const { type, projects, machines } = search;
  const wanted = type === undefined ? undefined : kindsOf(type);

  return {
    ...(hasItems(wanted) && { kinds: wanted }),
    ...(hasItems(projects) && { projects }),
    ...(hasItems(machines) && { machines }),
    ...startedBetween(search, day),
  };
}

function tally<Key>(rows: ReadonlyArray<Row>, key: (row: Row) => Key) {
  const counts = new Map<Key, number>();

  for (const row of rows) {
    counts.set(key(row), (counts.get(key(row)) ?? 0) + row.items);
  }

  return counts;
}

export interface LibraryCounted {
  readonly found: number | null;
  readonly types: ReadonlyArray<OverviewChoice<LibraryType>>;
  readonly projects: ReadonlyArray<FacetOption<string | null>>;
  readonly machines: ReadonlyArray<FacetOption<MachineId | null>>;
}

const isMaker = Schema.is(Schema.NullOr(MachineId));

export function describeCounts(
  rows: ReadonlyArray<Row> | null,
  search: LibrarySearch,
  places: SessionPlaces,
): LibraryCounted {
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

  const byType = tally(kept("projects", "machines"), ({ kind }) => kinds[kind].type);
  const byProject = tally(kept("type", "machines"), ({ project }) => project);
  const byMachine = tally(kept("type", "projects"), ({ machine }) => machine);
  const saved = new Set(rows?.map(({ kind }) => kinds[kind].type));

  const options = <Value extends string | null>(
    counts: ReadonlyMap<string | null, number>,
    ids: Iterable<Value>,
    label: (id: Value) => string,
  ) =>
    [...new Set(ids)]
      .map((value) => ({ value, label: label(value), count: rows && (counts.get(value) ?? 0) }))
      .toSorted(byLabel);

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
    projects: options(
      byProject,
      [...(rows ?? []).map(({ project }) => project), ...projects],
      (id) => projectOf(places, id).name,
    ),
    machines: options(
      byMachine,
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
  ];
}
