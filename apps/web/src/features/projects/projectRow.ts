import { AppRoute } from "#/app/routes.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { shownColumns } from "../overview/columnOrder.ts";
import {
  besideStackedName,
  detailNote,
  overviewCell,
  OverviewRow,
  stackedNameCell,
  type OverviewColumn,
  type RowMenu,
} from "../overview/OverviewTable.ts";
import { RepositoryTallies } from "../repositories/RepositoryTallies.ts";
import { CostCell } from "../usage/CostCell.ts";
import { icon, mark, serviceMarks } from "./directoryIcons.ts";
import { projectIdentity } from "./projectIdentity.ts";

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

function repositoriesCell<M>(
  h: Html.H<M>,
  { project, repositories }: OverviewProject,
  compact: boolean,
  span: string,
) {
  const { length } = project.links;

  const className =
    overviewCell +
    besideStackedName +
    span +
    "@max-machines:grid @max-machines:justify-items-end max-xs:justify-items-start " +
    "@max-machines:*:max-w-full @max-machines:*:flex-wrap @max-machines:*:justify-end " +
    (length > 0 ? "@max-machines:min-h-9.5 @max-machines:content-start " : "") +
    (compact ? "@machines:flex @machines:flex-wrap @machines:items-center @machines:gap-x-3" : "");

  return repositories === null || length === 0
    ? h.span
        .key("repositories")
        .class(className)
        .children(length === 0 ? nothing(h, "No repositories") : plural(length, "repo"))
    : RepositoryTallies(h, repositories, className);
}

function machinesCell<M>(
  h: Html.H<M>,
  { project, machines, services }: OverviewProject,
  view: ProjectsView,
) {
  if (machines.length === 0) {
    return emptyCell(h, { column: "machines", label: "No machines" });
  }

  const rest = machines.length - shownMachines;
  const besideServices = services.length > 0 && !view.hiddenColumns.includes("services");

  return h.span
    .key("machines")
    .class(
      overviewCell +
        "flex flex-wrap items-center gap-1.5 " +
        (besideServices ? "col-span-2" : "col-span-4"),
    )
    .children(
      machines.slice(0, shownMachines).map(({ id, label, machine }) =>
        h.span
          .key(id)
          .attr("title", label)
          .class("grid h-5 w-6 place-items-center")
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
  const className =
    secondaryCell +
    "@max-machines:-col-end-1 @max-machines:text-end " +
    (compact ? "@max-machines:min-h-5" : "@max-machines:min-h-9.5 max-xs:min-h-23");

  if (lastCommit === null) {
    if (
      repositories === null &&
      project.links.some(({ copies }) => copies.some(({ archived }) => !archived))
    ) {
      return h.span.key("activity").class(className).children();
    }

    return emptyCell(h, {
      column: "activity",
      label: repositories === null ? null : "No commits seen",
    });
  }

  const { committedAt: at, subject } = lastCommit;

  return h.span
    .key("activity")
    .class(className)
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
  { view, costs, menu }: { view: ProjectsView; costs: RecentCosts | null; menu: RowMenu<M> },
) {
  const { projectId } = item.project;
  const { compact, hiddenColumns } = view;

  const spans =
    item.project.links.length >= 10
      ? {
          name: "col-span-3 @min-[27rem]:col-span-4",
          repositories: "col-span-3 @min-[27rem]:col-span-2 ",
        }
      : {
          name: "col-span-3 @min-[22rem]:col-span-4",
          repositories: "col-span-3 @min-[22rem]:col-span-2 ",
        };

  const cells = {
    repositories: () => repositoriesCell(h, item, compact, spans.repositories),
    machines: () => machinesCell(h, item, view),
    services: () => servicesCell(h, item),
    activity: () => activityCell(h, item, compact),
    cost: () => CostCell(h, { costs, id: projectId, compact }),
  } satisfies Record<ProjectColumn, () => View.Content<M>>;

  return OverviewRow(h, {
    id: projectId,
    href: AppRoute.Project.href({ params: { projectId } }),
    label: item.name,
    menu,
    compact,
    identity: h.span
      .class(stackedNameCell + (hiddenColumns.includes("repositories") ? "col-span-4" : spans.name))
      .children(projectIdentity(h, item, compact)),
    cells: shownColumns(overviewColumns, view).map(({ column }) => cells[column]()),
  });
}
