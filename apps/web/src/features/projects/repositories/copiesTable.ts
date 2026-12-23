import { Html } from "effect/ui/html";
import { CircleDashed } from "lucide";

import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon, Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { RunActivity } from "../../actions/RunActivity.ts";
import { activeCloneFor, activeRunOn } from "../../actions/runLookup.ts";
import { CellContent } from "../../repositories/CellContent.ts";
import { repositoryTarget } from "../destinations.ts";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryCopies } from "../projectRepositories.ts";

export const repositoryLink = Html.ref("Repository in the project", "a");

interface CopiesTable {
  readonly machines: ReadonlyArray<Machine>;
  readonly repositories: ReadonlyArray<RepositoryCopies>;
  readonly runs: RunsSnapshot;
  readonly href: (key: string, machine?: Machine) => string;
}

function machineHeading<M>(h: Html.H<M>, machine: Machine) {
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

function copyCell<M>(
  h: Html.H<M>,
  { runs, href }: CopiesTable,
  { key, title, repository, cells }: RepositoryCopies,
  machine: Machine,
) {
  const cell = cells.get(machine.id);
  const name = machineLabel(machine);

  if (repository === null) {
    return h.td.key(machine.id).class("border-s border-line @max-machines:hidden");
  }

  const run = cell
    ? activeRunOn(runs, cell.entries)
    : activeCloneFor(runs, { machineId: machine.id, repositoryKey: repository.key });

  const activity =
    run &&
    h.span
      .class("mt-0.5 block text-xs")
      .children(RunActivity(h, { run, layout: "Inline", align: "Start" }));

  return h.td
    .key(machine.id)
    .class(
      "border-line p-0 @machines:border-s @max-machines:block @max-machines:border-t" +
        (cell || run ? "" : " @max-machines:hidden"),
    )
    .children(
      h.a
        .attr("href", href(key, machine))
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
            .children(
              cell
                ? CellContent(h, { cell, activity: activity ?? null, align: "Start" })
                : (activity ?? [
                    Icon(h, CircleDashed, "size-4.5 text-ink-muted/40"),
                    h.span.class("sr-only").children("no copy"),
                  ]),
            ),
        ),
    );
}

function repositoryNote({ link, repository }: RepositoryCopies) {
  if (repository !== null) {
    return link.purpose;
  }

  return link.copies.some(({ archived }) => archived) ? "Only in the archive" : "No copies found";
}

function repositoryHeading<M>(h: Html.H<M>, { href }: CopiesTable, copies: RepositoryCopies) {
  const { key, title, repository } = copies;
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
          h.span.class("block truncate text-[13px] font-normal text-ink-muted").children(note),
      ),
  ];

  const layout = "flex min-h-14 items-center gap-3 px-4 py-2";

  return h.th
    .attr("scope", "row")
    .class(
      "p-0 text-start @max-machines:block @machines:sticky @machines:start-0 @machines:z-[1] @machines:bg-surface",
    )
    .children(
      repository === null
        ? h.span.class(layout).children(content)
        : h.a
            .ref(repositoryLink.at(key))
            .attr("href", href(key))
            .class(layout + " hover:bg-surface-raised focus-visible:-outline-offset-2")
            .children(content),
    );
}

export function copiesTable<M>(h: Html.H<M>, table: CopiesTable) {
  const { machines, repositories } = table;

  return h.div
    .attrs({ role: "region", "aria-label": "Repositories by machine", tabindex: "0" })
    .class(
      "relative overflow-x-auto overscroll-x-contain @machines:rounded-xl @machines:border @machines:border-line @machines:bg-surface",
    )
    .children(
      h.table.class("w-full border-collapse @max-machines:block @machines:table-fixed").children(
        h.thead.class("@max-machines:sr-only").children(
          h.tr.children(
            h.th
              .attr("scope", "col")
              .class("sticky start-0 z-[1] w-54 bg-surface px-4 py-2.5 text-start font-semibold")
              .children("Repository"),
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
                  "border-line @machines:border-t @max-machines:block @max-machines:overflow-hidden @max-machines:rounded-xl @max-machines:border @max-machines:bg-surface",
                )
                .children(
                  repositoryHeading(h, table, repository),
                  machines.map((machine) => copyCell(h, table, repository, machine)),
                ),
            ),
          ),
      ),
    );
}
