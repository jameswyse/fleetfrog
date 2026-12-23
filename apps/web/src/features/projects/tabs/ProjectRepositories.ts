import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { CircleDashed } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon, Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { Project } from "@fleetfrog/protocol/projects";

import { CellContent } from "../../repositories/CellContent.ts";
import { repositoryTarget } from "../destinations.ts";
import { attentionFirst, projectRepositories } from "../projectRepositories.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryCopies } from "../projectRepositories.ts";

const copyHref = (key: string, machine?: Machine) =>
  AppRoute.Repositories.href({
    search: { repo: RepositoryKey.make(key), ...(machine && { machine: machine.id }) },
  });

function machineHeading(h: Html.H<never>, machine: Machine) {
  const online = machine.connection._tag === "Online";

  return h.th
    .key(machine.id)
    .attr("scope", "col")
    .class("w-42 border-s border-line px-4 py-2 text-start font-semibold")
    .children(
      h.span
        .class("flex items-center gap-2")
        .children(
          h.span
            .class("size-2 shrink-0 rounded-full " + (online ? "bg-clean" : "bg-ink-muted"))
            .attr("title", online ? "Online" : "Offline"),
          MachineGlyph(h, { key: machine.id, machine, className: "size-4.5 shrink-0" }),
          h.span
            .class("line-clamp-2 leading-tight wrap-break-word")
            .children(machineLabel(machine)),
          !online && h.span.class("text-xs font-normal text-ink-muted").children("Offline"),
        ),
    );
}

function copyCell(h: Html.H<never>, { key, title, cells }: RepositoryCopies, machine: Machine) {
  const cell = cells.get(machine.id);
  const place = h.td.key(machine.id);
  const name = machineLabel(machine);

  return cell === undefined
    ? place
        .class("border-s border-line px-4 @max-machines:hidden")
        .children(
          Icon(h, CircleDashed, "size-4.5 text-ink-muted/40"),
          h.span.class("sr-only").children(`Not on ${name}`),
        )
    : place.class("border-line p-0 @machines:border-s @max-machines:block").children(
        h.a
          .attr("href", copyHref(key, machine))
          .class(
            "flex min-h-14 items-center gap-3 px-4 py-2 hover:bg-surface-raised focus-visible:-outline-offset-2",
          )
          .children(
            h.span.class("sr-only @max-machines:hidden").children(`${title} on ${name}: `),
            h.span
              .class("flex w-32 shrink-0 items-center gap-2 text-ink-muted @machines:hidden")
              .children(
                MachineGlyph(h, {
                  key: `${key}-${machine.id}`,
                  machine,
                  className: "size-4 shrink-0",
                }),
                h.span.class("truncate").children(name),
              ),
            h.span
              .class("min-w-0 flex-1")
              .children(CellContent(h, { cell, activity: null, align: "Start" })),
          ),
      );
}

function repositoryNote({ link, cells }: RepositoryCopies) {
  if (cells.size > 0) {
    return link.purpose;
  }

  return link.copies.some(({ archived }) => archived) ? "Only in the archive" : "No copies found";
}

function repositoryHeading(h: Html.H<never>, repository: RepositoryCopies) {
  const { key, title, cells } = repository;
  const note = repositoryNote(repository);
  const target = repositoryTarget(key);

  const host = gitHost(
    target === null
      ? { _tag: "RootCommit", sha: key }
      : { _tag: "Remote", host: target.host, path: target.path },
  );

  const content = [
    HostIcon(h, host, "shrink-0"),
    h.span
      .class("min-w-0")
      .children(
        h.span.class("block truncate font-semibold").children(title),
        note !== "" &&
          h.span.class("block truncate text-[13px] font-normal text-ink-muted").children(note),
      ),
  ];

  const place = h.th
    .attr("scope", "row")
    .class(
      "p-0 text-start @max-machines:block @machines:sticky @machines:start-0 @machines:z-[1] @machines:bg-surface",
    );

  const layout = "flex min-h-14 items-center gap-3 px-4 py-2";

  return cells.size === 0
    ? place.children(h.span.class(layout).children(content))
    : place.children(
        h.a
          .attr("href", copyHref(key))
          .class(layout + " hover:bg-surface-raised focus-visible:-outline-offset-2")
          .children(content),
      );
}

export const ProjectRepositories = Html.component({
  name: "ProjectRepositories",
  props: Schema.Struct({ project: Project }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { projectId, links } = h.props.project;
    const fleet = currentFleet(h.queries.fleet);

    const heading = (action: ReturnType<typeof forwardLink<never>> | null) =>
      h.div
        .class("flex min-h-9 items-center")
        .children(h.h3.class("font-semibold").children("Repositories"), action);

    if (links.length === 0) {
      return h.section
        .class("space-y-2")
        .children(
          heading(
            forwardLink(
              h,
              AppRoute.Project.href({ params: { projectId }, search: { tab: "links" } }),
              "Link repositories",
            ),
          ),
          h.p
            .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
            .children("No repositories linked yet."),
        );
    }

    if (fleet === null) {
      return waitingForHub(h, h.queries.fleet, "pane");
    }

    const { machines, repositories } = projectRepositories(links, fleet);

    return h.section.class("@container space-y-2").children(
      heading(forwardLink(h, AppRoute.Repositories.href(), "Open Repos")),
      h.div
        .attrs({ role: "region", "aria-label": "Repositories by machine", tabindex: "0" })
        .class(
          "relative overflow-x-auto overscroll-x-contain @machines:rounded-xl @machines:border @machines:border-line @machines:bg-surface",
        )
        .children(
          h.table
            .class("w-full border-collapse @max-machines:block @machines:table-fixed")
            .children(
              h.thead.class("@max-machines:sr-only").children(
                h.tr.children(
                  h.th
                    .attr("scope", "col")
                    .class(
                      "sticky start-0 z-[1] w-54 bg-surface px-4 py-2.5 text-start font-semibold",
                    )
                    .children("Repository"),
                  machines.map((machine) => machineHeading(h, machine)),
                ),
              ),
              h.tbody
                .class(
                  "@max-machines:grid @max-machines:grid-cols-[minmax(0,1fr)] @max-machines:items-start @max-machines:gap-3 @min-[36rem]:@max-machines:grid-cols-2",
                )
                .children(
                  attentionFirst(repositories).map((repository) =>
                    h.tr
                      .key(repository.key)
                      .class(
                        "border-line @machines:border-t @max-machines:block @max-machines:divide-y @max-machines:divide-line @max-machines:overflow-hidden @max-machines:rounded-xl @max-machines:border @max-machines:bg-surface",
                      )
                      .children(
                        repositoryHeading(h, repository),
                        machines.map((machine) => copyCell(h, repository, machine)),
                      ),
                  ),
                ),
            ),
        ),
    );
  },
});
