import { Html } from "effect/ui/html";
import { CircleDashed } from "lucide";

import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon, Icon } from "#/ui/Icon.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { unfinishedCloneFor } from "../../actions/runLookup.ts";
import { machineCell } from "../../repositories/machineCell.ts";
import { selectionKey } from "../../repositories/RepositorySelection.ts";
import { repositoryTarget } from "../destinations.ts";
import { icon } from "../directoryIcons.ts";
import { subtle } from "../directoryModel.ts";
import { machineName } from "./machineName.ts";

import type { MenuArea } from "#/ui/ContextMenu.ts";
import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectLink } from "@fleetfrog/protocol/projects";

import type { RepositoryCopies } from "../projectRepositories.ts";

export const repositoryLink = Html.ref("Repository in the project", "a");
export const copyLink = Html.ref("Copy in the project", "a");

interface CopiesTable<M> {
  readonly area: MenuArea<M>;
  readonly machines: ReadonlyArray<Machine>;
  readonly repositories: ReadonlyArray<RepositoryCopies>;
  readonly runs: RunsSnapshot;
  readonly href: (key: string, machine?: Machine) => string;
  readonly blocked: boolean;
  readonly onEdit: (link: ProjectLink) => M;
}

export const involves =
  ({ id }: Machine, runs: RunsSnapshot) =>
  ({ repository, cells }: RepositoryCopies) =>
    cells.has(id) ||
    (repository !== null &&
      unfinishedCloneFor(runs, { machineId: id, repositoryKeys: [repository.key] }) !== undefined);

function machineHeading<M>(h: Html.H<M>, machine: Machine) {
  return h.th
    .key(machine.id)
    .attr("scope", "col")
    .class("w-42 border-line px-4 nth-2:border-s py-2 text-start font-semibold")
    .children(
      machineName(h, {
        key: machine.id,
        machine,
        className: "line-clamp-2 wrap-break-word",
      }),
    );
}

function copyCell<M>(
  h: Html.H<M>,
  { runs, href }: CopiesTable<M>,
  copies: RepositoryCopies,
  machine: Machine,
) {
  const { key, title, repository } = copies;

  const place = h.td
    .key(machine.id)
    .class(
      "border-line p-0 @machines:nth-2:border-s @max-machines:block",
      machine.connection._tag === "Offline" && "@machines:bg-canvas",
    );

  if (repository === null) {
    return place.class("@max-machines:hidden");
  }

  const link = h.a
    .ref(copyLink.at(selectionKey({ repository: repository.key, machine: machine.id })))
    .attr("href", href(key, machine))
    .class(
      "flex min-h-14 items-center gap-3 px-4 py-2 max-xs:flex-wrap max-xs:gap-y-0 max-xs:px-3 hover:bg-surface-raised focus-visible:-outline-offset-2 @max-machines:forced-colors:not-focus-visible:hover:outline-1 @max-machines:forced-colors:not-focus-visible:-outline-offset-1",
    )
    .children(
      h.span
        .class("sr-only")
        .children(
          `${title} on `,
          h.span.class("@max-machines:hidden").children(`${machineLabel(machine)}: `),
        ),
      h.span
        .class("w-34 shrink-0 text-ink-muted max-xs:w-full @machines:hidden")
        .children(machineName(h, { key: `${key}-${machine.id}`, machine, className: "truncate" })),
      h.span.class("min-w-0 flex-1").children(
        machineCell(h, {
          repository,
          machine,
          runs,
          align: "Start",
          absent: [
            Icon(h, CircleDashed, "size-4.5 text-ink-muted/40"),
            h.span.class("sr-only").children("no copy"),
          ],
        }),
      ),
    );

  return place.class(!involves(machine, runs)(copies) && "@max-machines:hidden").children(link);
}

function repositoryNote({ link, repository }: RepositoryCopies) {
  if (repository !== null) {
    return link.purpose;
  }

  return link.copies.some(({ archived }) => archived) ? "Only in the archive" : "No copies found";
}

function repositoryRowHeader<M>(
  h: Html.H<M>,
  { href, blocked, onEdit, area }: CopiesTable<M>,
  copies: RepositoryCopies,
) {
  const { key, title, link, repository } = copies;
  const note = repositoryNote(copies);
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
          h.span.class("block truncate text-[0.8125rem] font-normal text-ink-muted").children(note),
      ),
  ];

  const layout = "flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 ps-4 pe-1 max-xs:flex-wrap";

  return h.th
    .attr("scope", "row")
    .class(
      "border-line p-0 text-start @max-machines:block @max-machines:border-b @machines:sticky @machines:start-0 @machines:z-[1] @machines:bg-surface @machines:group-hover/row:bg-row-hover @machines:group-has-focus-visible/row:bg-row-hover",
      "@machines:forced-colors:group-hover/row:outline-1 @machines:forced-colors:group-has-focus-visible/row:outline-1 @machines:forced-colors:-outline-offset-1",
    )
    .children(
      area(link.linkId)
        .class("flex items-center pe-1.5")
        .children(
          repository === null
            ? h.span.class(layout).children(content)
            : h.a
                .ref(repositoryLink.at(key))
                .attr("href", href(key))
                .class(layout + " hover:bg-surface-raised focus-visible:-outline-offset-2")
                .children(content),
          h.button
            .class(subtle + " shrink-0 font-normal")
            .attrs({ type: "button", "aria-label": `Edit ${title}`, title: "Edit repo" })
            .disabled(blocked)
            .on("click", onEdit(link))
            .children(icon(h, "edit")),
        ),
    );
}

export function copiesTable<M>(h: Html.H<M>, table: CopiesTable<M>) {
  const { machines, repositories } = table;

  return h.div
    .attrs({
      role: "region",
      "aria-label": "Repos by machine",
      tabindex: "0",
      "data-preview-grid": "",
    })
    .class(
      "relative overflow-x-auto overscroll-x-contain @machines:rounded-xl @machines:border @machines:border-line @machines:bg-surface",
    )
    .children(
      h.table.class("w-full border-collapse @max-machines:block @machines:table-fixed").children(
        h.thead.class("section-heading border-b border-line @max-machines:sr-only").children(
          h.tr.class("bg-inherit").children(
            h.th
              .attr("scope", "col")
              .class("sticky start-0 z-[1] w-54 bg-inherit px-4 py-2.5 text-start font-semibold")
              .children("Repo"),
            machines.map((machine) => machineHeading(h, machine)),
          ),
        ),
        h.tbody
          .class(
            "@max-machines:grid @max-machines:grid-cols-[minmax(0,1fr)] @max-machines:items-start @max-machines:gap-3 @min-[36rem]:@max-machines:grid-cols-2",
          )
          .children(
            repositories.map((repository) =>
              h.tr
                .key(repository.key)
                .class(
                  "group/row border-line @machines:hover:bg-row-hover @machines:has-focus-visible:bg-row-hover @machines:forced-colors:hover:outline-1 @machines:forced-colors:has-focus-visible:outline-1 @machines:forced-colors:-outline-offset-1 @max-machines:block @max-machines:overflow-hidden @max-machines:rounded-xl @max-machines:border @max-machines:bg-surface",
                )
                .children(
                  repositoryRowHeader(h, table, repository),
                  machines.map((machine) => copyCell(h, table, repository, machine)),
                ),
            ),
          ),
      ),
    );
}
