import { Array, DateTime, Option, Schema } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { calendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import {
  HistoryTool,
  type ListedSession,
  type SessionCounts,
  type StartedBy,
} from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { ungrouped, type GroupChoice, type GroupSelection } from "../overview/overviewSections.ts";
import { projectTitle } from "../projects/projectLabels.ts";
import { startedBetween } from "./sessionDates.ts";

import type { AppRoute } from "#/app/routes.ts";

import type { Group } from "../groups/groupCommands.ts";
import type { Snapshot } from "../projects/directoryModel.ts";
import type { Day, SessionFilter } from "./sessionQueries.ts";

type Counted = NonNullable<SessionCounts>[number];
type Rows = ReadonlyArray<Pick<Counted, "project" | "machine" | "tool" | "sessions">>;
type Row = Rows[number];

export type SessionSearch = Extract<AppRoute, { _tag: "Sessions" }>["search"];

export interface SessionProject {
  readonly id: string | null;
  readonly name: string;
  readonly icon: string | null;
  readonly group: Group | null;
}

export interface SessionPlaces {
  readonly groups: ReadonlyArray<Group>;
  readonly projects: ReadonlyMap<string, SessionProject>;
  readonly machines: ReadonlyMap<string, string>;
}

export function sessionPlaces(snapshot: Snapshot): SessionPlaces {
  const { groups, appearances } = snapshot.directory;
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const appearance = new Map(appearances.map((item) => [item.projectId, item]));

  return {
    groups,
    projects: new Map(
      snapshot.projects.map((project) => {
        const { groupId = null, icon = null } = appearance.get(project.projectId) ?? {};

        return [
          project.projectId,
          {
            id: project.projectId,
            name: projectTitle(snapshot, project),
            icon,
            group: groupId === null ? null : (groupsById.get(groupId) ?? null),
          },
        ];
      }),
    ),
    machines: new Map(snapshot.machines.map(({ machineId, label }) => [machineId, label])),
  };
}

export function projectOf({ projects }: SessionPlaces, id: string | null): SessionProject {
  if (id === null) {
    return { id, name: "No project", icon: null, group: null };
  }

  return projects.get(id) ?? { id, name: "Unknown project", icon: null, group: null };
}

export function machineName({ machines }: Pick<SessionPlaces, "machines">, id: string) {
  return machines.get(id) ?? "Unknown machine";
}

export function shownGroup({ group }: SessionSearch, { groups }: SessionPlaces): GroupSelection {
  return groups.length > 0 && (group === ungrouped || groups.some(({ id }) => id === group))
    ? (group ?? null)
    : null;
}

function groupOf({ projects }: SessionPlaces, id: string | null): GroupSelection {
  const project = id === null ? undefined : projects.get(id);

  return project === undefined ? null : (project.group?.id ?? ungrouped);
}

function inGroup(places: SessionPlaces, project: string | null, selection: GroupSelection) {
  return selection === null || selection === groupOf(places, project);
}

function chosen<Item>(items: ReadonlyArray<Item> | undefined) {
  return items !== undefined && Array.isReadonlyArrayNonEmpty(items) ? items : undefined;
}

export function filterCount({ projects, machines, agents, period, from, to }: SessionSearch) {
  return [
    ...(projects ?? []),
    ...(machines ?? []),
    ...(agents ?? []),
    period,
    period === undefined ? from : undefined,
    period === undefined ? to : undefined,
  ].filter((value) => value !== undefined).length;
}

export function sessionFilter(
  search: SessionSearch,
  places: SessionPlaces,
  day: Day,
): SessionFilter | null {
  const { machines, agents } = search;
  const group = shownGroup(search, places);

  const candidates =
    group === null ? search.projects : (chosen(search.projects) ?? [...places.projects.keys()]);

  const projects = chosen(candidates?.filter((project) => inGroup(places, project, group)));

  if (group !== null && projects === undefined) {
    return null;
  }

  const wantedMachines = chosen(machines);
  const tools = chosen(agents);

  return {
    ...(projects !== undefined && { projects }),
    ...(wantedMachines !== undefined && { machines: wantedMachines }),
    ...(tools !== undefined && { tools }),
    ...startedBetween(search, day),
  };
}

function tally<Key>(rows: Rows, key: (row: Row) => Key) {
  const counts = new Map<Key, number>();

  for (const row of rows) {
    counts.set(key(row), (counts.get(key(row)) ?? 0) + row.sessions);
  }

  return counts;
}

const isMachineId = Schema.is(MachineId);

const total = (rows: Rows) => rows.reduce((sum, { sessions }) => sum + sessions, 0);

export interface FacetOption<Value> {
  readonly value: Value;
  readonly label: string;
  readonly count: number | null;
}

const byLabel = <Value>(left: FacetOption<Value>, right: FacetOption<Value>) =>
  left.label.localeCompare(right.label, undefined, { numeric: true });

export interface SessionCounted {
  readonly found: number | null;
  readonly groups: ReadonlyArray<GroupChoice>;
  readonly projects: ReadonlyArray<FacetOption<string | null>>;
  readonly machines: ReadonlyArray<FacetOption<MachineId>>;
  readonly agents: ReadonlyArray<FacetOption<HistoryTool>>;
}

export function describeCounts(
  rows: Rows | null,
  search: SessionSearch,
  places: SessionPlaces,
): SessionCounted {
  const group = shownGroup(search, places);
  const projects = chosen(search.projects);
  const machines = chosen<string>(search.machines);
  const agents = chosen(search.agents);

  const passes = {
    projects: ({ project }: Row) =>
      inGroup(places, project, group) && (projects?.includes(project) ?? true),
    machines: ({ machine }: Row) => machines?.includes(machine) ?? true,
    agents: ({ tool }: Row) => agents?.includes(tool) ?? true,
  };

  const kept = (...facets: ReadonlyArray<keyof typeof passes>) =>
    rows?.filter((row) => facets.every((facet) => passes[facet](row))) ?? [];

  const byGroup = tally(rows ?? [], ({ project }) => groupOf(places, project));
  const byProject = tally(kept("machines", "agents"), ({ project }) => project);
  const byMachine = tally(kept("projects", "agents"), ({ machine }) => machine);
  const byAgent = tally(kept("projects", "machines"), ({ tool }) => tool);

  const count = <Key>(counts: ReadonlyMap<Key, number>, key: Key) =>
    rows === null ? null : (counts.get(key) ?? 0);

  const loose = count(byGroup, ungrouped);

  const options = <Value extends string | null>(
    counts: ReadonlyMap<string | null, number>,
    ids: Iterable<Value>,
    label: (id: Value) => string,
  ) =>
    [...new Set(ids)]
      .map((value) => ({ value, label: label(value), count: count(counts, value) }))
      .toSorted(byLabel);

  return {
    found: rows && total(kept("projects", "machines", "agents")),
    groups: [
      { selection: null, label: "All", count: rows && total(rows) },
      ...places.groups.map(({ id, name }) => ({
        selection: id,
        label: name,
        count: count(byGroup, id),
      })),
      ...(places.groups.length > 0 && (loose === null || loose > 0 || group === ungrouped)
        ? [{ selection: ungrouped, label: "Other projects", count: loose }]
        : []),
    ],
    projects: options(
      byProject,
      [
        ...places.projects.keys(),
        ...(rows === null ? [null] : rows.map(({ project }) => project)),
        ...(projects ?? []),
      ].filter((project) => inGroup(places, project, group)),
      (id) => projectOf(places, id).name,
    ),
    machines: options(
      byMachine,
      [
        ...(rows === null ? places.machines.keys() : rows.map(({ machine }) => machine)),
        ...(machines ?? []),
      ].filter(isMachineId),
      (id) => machineName(places, id),
    ),
    agents: options(byAgent, HistoryTool.literals.toSorted(), (tool) => agentNames[tool]),
  };
}

export function instant(at: string | null) {
  return at === null ? null : Option.getOrNull(DateTime.make(at));
}

export function startOf({ startedAt }: Pick<ListedSession, "startedAt">) {
  return instant(startedAt);
}

export function startDay(session: Pick<ListedSession, "startedAt">, zone: DateTime.TimeZone) {
  const at = startOf(session);

  return at === null ? null : calendarDay(at, zone);
}

export function sessionTitle({ title }: Pick<ListedSession, "title">) {
  return title?.trim() || "No opening prompt";
}

export function starterText({ kind, session, title }: StartedBy) {
  if (session === null) {
    return kind === "subagent"
      ? "Subagent of a session FleetFrog doesn’t have"
      : "Started by another agent";
  }

  const starter = title?.trim() || "a session with no opening prompt";

  return kind === "subagent" ? `Subagent of ${starter}` : `Started by ${starter}`;
}

export function sessionDays(sessions: ReadonlyArray<ListedSession>, { zone }: Day) {
  const days = Map.groupBy(sessions, (session) => startDay(session, zone));

  return [...days].map(([date, items]) => ({ date, items }));
}
