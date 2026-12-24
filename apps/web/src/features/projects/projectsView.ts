import { DateTime, Schema } from "effect";

import {
  overviewSections,
  searchedItems,
  type GroupSelection,
} from "../overview/overviewSections.ts";
import { summariseCell, type CellSummary } from "../repositories/cellSummary.ts";
import { repositoryTotals, type RepositoryTotals } from "../repositories/repositoryTotals.ts";
import { costRank } from "../usage/recentCosts.ts";
import { projectTitle, repositoryTitle } from "./projectLabels.ts";
import { serviceKind } from "./referenceDraft.ts";

import type { Commit } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet, Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectColumn, ProjectsView } from "@fleetfrog/protocol/domain/preferences";
import type { OpenProblems, Project } from "@fleetfrog/protocol/projects";

import type { RecentCosts } from "../usage/recentCosts.ts";
import type { Snapshot } from "./directoryModel.ts";

export const ProjectFilter = Schema.Literals([
  "openProblems",
  "uncommitted",
  "toPush",
  "toPull",
  "problems",
]);
export type ProjectFilter = typeof ProjectFilter.Type;

type ServiceKind = ReturnType<typeof serviceKind>;

interface ProjectMachine {
  readonly id: string;
  readonly label: string;
  readonly machine: Machine | null;
}

export interface OverviewProject {
  readonly project: Project;
  readonly name: string;
  readonly groupId: string | null;
  readonly icon: string | null;
  readonly repositoryNames: ReadonlyArray<string>;
  readonly repositories: RepositoryTotals | null;
  readonly openProblems: number | null;
  readonly machines: ReadonlyArray<ProjectMachine>;
  readonly services: ReadonlyArray<ServiceKind>;
  readonly lastCommit: Commit | null;
}

function summariseRepository({ checkouts }: Repository): ReadonlyArray<CellSummary> {
  return [...Map.groupBy(checkouts, ({ machineId }) => machineId).values()].flatMap(
    (entries) => summariseCell(entries) ?? [],
  );
}

function newestCommit(cells: ReadonlyArray<CellSummary>) {
  return cells
    .flatMap(({ entries }) => entries)
    .flatMap(({ checkout: { status } }) =>
      status._tag === "Read" ? (status.git.lastCommit ?? []) : [],
    )
    .reduce<Commit | null>(
      (newest, commit) =>
        newest === null || DateTime.isGreaterThan(commit.committedAt, newest.committedAt)
          ? commit
          : newest,
      null,
    );
}

export function describeProjects(
  snapshot: Snapshot,
  fleet: Fleet | null,
  openProblems: OpenProblems | null,
): ReadonlyArray<OverviewProject> {
  const appearances = new Map(snapshot.directory.appearances.map((item) => [item.projectId, item]));
  const labels = new Map(snapshot.machines.map(({ machineId, label }) => [machineId, label]));
  const machines = new Map<string, Machine>(fleet?.machines.map((item) => [item.id, item]));
  const repositories = new Map<string, Repository>(fleet?.repositories.map((r) => [r.key, r]));

  const problems = new Map(openProblems?.map((count) => [count.projectId, count.problems]));

  return snapshot.projects.map((project) => {
    const { links, references } = project;
    const { groupId = null, icon = null } = appearances.get(project.projectId) ?? {};

    const linked = links.map(({ key }) => {
      const repository = repositories.get(key);

      return repository === undefined ? [] : summariseRepository(repository);
    });

    const machineIds = new Set([
      ...links.flatMap(({ copies }) =>
        copies.filter(({ archived }) => !archived).map(({ machineId }) => machineId),
      ),
      ...references.flatMap(({ target }) => (target._tag === "Folder" ? target.machineId : [])),
    ]);

    return {
      project,
      name: projectTitle(snapshot, project),
      groupId,
      icon,
      repositoryNames: links.map(repositoryTitle),
      repositories: fleet && repositoryTotals(linked),
      openProblems: openProblems && (problems.get(project.projectId) ?? 0),
      machines: [...machineIds]
        .map((id) => ({
          id,
          label: labels.get(id) ?? "Unknown machine",
          machine: machines.get(id) ?? null,
        }))
        .toSorted((left, right) => left.label.localeCompare(right.label)),
      services: [
        ...new Set(
          references.flatMap(({ target }) => (target._tag === "Folder" ? [] : serviceKind(target))),
        ),
      ].toSorted(),
      lastCommit: newestCommit(linked.flat()),
    };
  });
}

const filterCount = ({ repositories, openProblems }: OverviewProject, filter: ProjectFilter) =>
  filter === "openProblems" ? openProblems : repositories && repositories[filter];

const passesFilter = (item: OverviewProject, filter: ProjectFilter) =>
  (filterCount(item, filter) ?? 0) > 0;

const searchedWords = ({ repositoryNames, services, machines, project }: OverviewProject) => [
  ...repositoryNames,
  ...services,
  ...machines.map(({ label }) => label),
  ...project.references.map(({ label }) => label),
];

function sortValue(item: OverviewProject, by: ProjectColumn, costs: RecentCosts | null) {
  switch (by) {
    case "repositories":
      return item.project.links.length;
    case "machines":
    case "services":
      return item[by].length;
    case "activity":
      return item.lastCommit && DateTime.toEpochMillis(item.lastCommit.committedAt);
    case "cost":
      return costRank(costs, item.project.projectId);

    default: {
      const _exhaustive: never = by;

      return _exhaustive;
    }
  }
}

export function countPassing(
  { directory }: Snapshot,
  projects: ReadonlyArray<OverviewProject>,
  options: { readonly selection: GroupSelection; readonly search: string },
) {
  const searched = searchedItems(directory.groups, projects, { ...options, words: searchedWords });

  return (filter: ProjectFilter) =>
    searched.some((item) => filterCount(item, filter) === null)
      ? null
      : searched.filter((item) => passesFilter(item, filter)).length;
}

export function projectSections(
  { directory }: Snapshot,
  projects: ReadonlyArray<OverviewProject>,
  options: {
    readonly selection: GroupSelection;
    readonly search: string;
    readonly filters: ReadonlyArray<ProjectFilter>;
    readonly view: Pick<ProjectsView, "sort" | "grouped" | "hideEmptyGroups">;
    readonly costs: RecentCosts | null;
  },
) {
  const { selection, search, filters, view, costs } = options;

  return overviewSections(directory.groups, projects, {
    selection,
    search,
    words: searchedWords,
    passes:
      filters.length === 0 ? null : (item) => filters.some((filter) => passesFilter(item, filter)),
    view,
    sortValue: (item, by: ProjectColumn) => sortValue(item, by, costs),
  });
}
