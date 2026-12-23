import { AppRoute } from "#/app/routes.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sharedElement } from "#/ui/sharedElement.ts";
import { projectColumns } from "@fleetfrog/protocol/domain/preferences";

import {
  detailNote,
  overviewCell,
  OverviewRow,
  type OverviewColumn,
} from "../overview/OverviewTable.ts";
import { RepositoryTallies } from "../repositories/RepositoryTallies.ts";
import { CostCell } from "../usage/CostCell.ts";
import { icon, mark, serviceMarks } from "./directoryIcons.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ProjectColumn, ProjectsView } from "@fleetfrog/protocol/domain/preferences";

import type { RecentCosts } from "../usage/recentCosts.ts";
import type { OverviewProject } from "./projectsView.ts";

export const overviewColumns = [
  { column: "repositories", label: "Repos" },
  { column: "machines", label: "Machines" },
  { column: "services", label: "Services" },
  { column: "activity", label: "Last commit" },
  { column: "cost", label: "Cost" },
] as const satisfies ReadonlyArray<OverviewColumn<ProjectColumn>>;

const shownMachines = 3;
const secondaryCell = overviewCell + "col-span-2 ";

function nothing<M>(h: Html.H<M>, label: string) {
  return h.span
    .class("text-ink-muted")
    .children(
      h.span.attr("aria-hidden", "true").children("–"),
      h.span.class("sr-only").children(label + " "),
    );
}

function emptyCell<M>(
  h: Html.H<M>,
  { column, label }: { column: ProjectColumn; label: string | null },
) {
  return h.span
    .key(column)
    .class(overviewCell + "@max-machines:hidden")
    .children(label !== null && nothing(h, label));
}

function identity<M>(h: Html.H<M>, item: OverviewProject, compact: boolean) {
  const { project, name, repositoryNames } = item;
  const { projectId } = project;

  return h.span
    .class(overviewCell + "col-span-4 flex items-center " + (compact ? "gap-3" : "gap-3.5"))
    .children(
      h.span
        .class(
          "shared-element grid shrink-0 place-items-center " +
            (compact ? "" : "size-9 rounded-lg bg-fill"),
        )
        .onMount(sharedElement({ name: "project-icon-" + projectId }))
        .children(
          PickedIcon(h, {
            key: projectId,
            icon: item.icon,
            fallback: "project",
            className: "size-5",
          }),
        ),
      h.span.class("min-w-0").children(
        h.span
          .onMount(sharedElement({ name: "project-name-" + projectId }))
          .class(
            "shared-element block w-fit max-w-full truncate leading-snug font-semibold text-ink group-hover:text-accent-text " +
              (compact ? "text-[0.9375rem]" : "text-base"),
          )
          .children(name),
        repositoryNames.length > 0 &&
          h.span
            .attr("aria-hidden", "true")
            .class(detailNote(compact))
            .children(repositoryNames.join(", ")),
      ),
    );
}

function repositoriesCell<M>(
  h: Html.H<M>,
  { project, repositories }: OverviewProject,
  compact: boolean,
) {
  const className =
    overviewCell +
    "col-span-2 @max-machines:grid @max-machines:justify-items-end " +
    (compact ? "@machines:flex @machines:flex-wrap @machines:items-center @machines:gap-x-3" : "");

  const { length } = project.links;

  return repositories === null || length === 0
    ? h.span
        .key("repositories")
        .class(className)
        .children(length === 0 ? nothing(h, "No repositories") : plural(length, "repo"))
    : RepositoryTallies(h, repositories, className);
}

function machinesCell<M>(h: Html.H<M>, { project, machines }: OverviewProject) {
  if (machines.length === 0) {
    return emptyCell(h, { column: "machines", label: "No machines" });
  }

  const rest = machines.length - shownMachines;

  return h.span
    .key("machines")
    .class(secondaryCell + "flex flex-wrap items-center gap-1.5")
    .children(
      machines.slice(0, shownMachines).map(({ id, label, machine }) =>
        h.span
          .key(id)
          .attr("title", label)
          .children(
            machine === null
              ? icon(h, "machine")
              : MachineArt(h, { key: `${project.projectId}-${id}`, machine, className: "w-6" }),
            h.span.class("sr-only").children(`On ${label} `),
          ),
      ),
      rest > 0 &&
        h.span
          .attr(
            "title",
            machines
              .slice(shownMachines)
              .map(({ label }) => label)
              .join(", "),
          )
          .class("text-[0.8125rem] text-ink-muted tabular-nums")
          .children(`+${rest}`, h.span.class("sr-only").children(" more ")),
    );
}

function servicesCell<M>(h: Html.H<M>, { services }: OverviewProject) {
  if (services.length === 0) {
    return emptyCell(h, { column: "services", label: "No services" });
  }

  return h.span
    .key("services")
    .class(secondaryCell + "flex items-center gap-2")
    .children(
      services.map((service) => {
        const { name, path, tone } = serviceMarks[service];

        return h.span
          .key(service)
          .attr("title", name)
          .children(mark(h, path, tone), h.span.class("sr-only").children(name + " "));
      }),
    );
}

function activityCell<M>(
  h: Html.H<M>,
  { project, lastCommit, repositories }: OverviewProject,
  compact: boolean,
) {
  if (lastCommit === null) {
    return emptyCell(h, {
      column: "activity",
      label: repositories === null ? null : "No commits seen",
    });
  }

  const { committedAt: at, subject } = lastCommit;

  return h.span
    .key("activity")
    .class(secondaryCell + "@max-machines:-col-end-1 @max-machines:text-end")
    .children(
      h.span
        .class("block truncate " + (compact ? "text-ink-muted" : "font-medium"))
        .children(
          h.span
            .class("@max-machines:hidden")
            .children(RelativeTime(h, { key: project.projectId, props: { at } })),
          h.span
            .class("@machines:hidden")
            .children(
              RelativeTime(h, { key: `${project.projectId}-age`, props: { at, format: "age" } }),
            ),
        ),
      h.span.class(detailNote(compact)).children(subject),
    );
}

export function projectRow<M>(
  h: Html.H<M>,
  item: OverviewProject,
  { view, costs }: { view: ProjectsView; costs: RecentCosts | null },
) {
  const { projectId } = item.project;
  const { compact, hiddenColumns } = view;

  const cells = {
    repositories: () => repositoriesCell(h, item, compact),
    machines: () => machinesCell(h, item),
    services: () => servicesCell(h, item),
    activity: () => activityCell(h, item, compact),
    cost: () => CostCell(h, { costs, id: projectId, compact }),
  } satisfies Record<ProjectColumn, () => View.Content<M>>;

  return OverviewRow(h, {
    id: projectId,
    href: AppRoute.Project.href({ params: { projectId } }),
    label: item.name,
    compact,
    identity: identity(h, item, compact),
    cells: projectColumns
      .filter((column) => !hiddenColumns.includes(column))
      .map((column) => cells[column]()),
  });
}
