import { DateTime } from "effect";
import { ArrowUp, Archive, GitBranch, FolderGit2, MessageSquare } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { ContextMenu, openInNewTab } from "#/ui/ContextMenu.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";

import { shownColumns } from "../../overview/columnOrder.ts";
import {
  overviewCell,
  OverviewRow,
  overviewRow,
  stackedNameCell,
  besideStackedName,
} from "../../overview/OverviewTable.ts";
import { visibilityAction } from "../gridActions.ts";
import { localWorkFocus } from "./localWorkFocus.ts";

import type { Html } from "effect/ui/html";

import type { ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import type { LocalWorkPage, LocalWorkRow } from "@fleetfrog/protocol/dashboard/localWork";
import type { LocalWorkView } from "@fleetfrog/protocol/domain/preferences";
import type { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import type { GridEdit } from "../gridLayout.ts";

export const columns = [
  { column: "machine", label: "Machine" },
  { column: "work", label: "Local work" },
  { column: "session", label: "Last session in folder" },
] as const;

function rowId(row: LocalWorkRow) {
  return encodeURIComponent(JSON.stringify([row.machine, row.path, row.kind, row.branch]));
}

function checkoutHref(row: LocalWorkRow) {
  return AppRoute.RepositoryGrid.href({
    search: { repo: row.repository, machine: row.machine, path: row.path },
  });
}

function status<M>(h: Html.H<M>, row: LocalWorkRow, format: "age" | "phrase") {
  const label = row.kind === "stashes" ? "Stashed " : "Edited ";
  const { workedAt } = row;

  return h.span
    .key("work")
    .class(
      overviewCell + "col-span-6 flex flex-wrap items-center gap-y-1",
      format === "age" ? "gap-x-2 text-[0.8125rem] wrap-anywhere" : "gap-x-3",
    )
    .children(
      row.kind === "cleanup" && h.span.class("text-clean").children("Merged and clean"),
      row.changes > 0 && h.span.class("text-changes").children("● ", plural(row.changes, "change")),
      row.ahead > 0 &&
        h.span
          .class("inline-flex items-center gap-1 text-sync")
          .children(Icon(h, ArrowUp), `${row.ahead} to push`),
      row.upstream &&
        h.span
          .class("text-changes")
          .children(row.upstream === "gone" ? "Upstream deleted" : "No upstream"),
      row.stashes > 0 &&
        h.span
          .class("inline-flex items-center gap-1 text-sync")
          .children(Icon(h, Archive), plural(row.stashes, "stash", "stashes")),
      workedAt &&
        h.span
          .class("text-ink-muted", format === "age" && "ms-auto tabular-nums")
          .children(
            format === "age"
              ? [
                  h.span
                    .class("sr-only")
                    .children(label, dateAndTime.format(DateTime.toDate(workedAt))),
                  h.span
                    .attr("aria-hidden", "true")
                    .children(
                      RelativeTime(h, { key: rowId(row), props: { at: workedAt, format } }),
                    ),
                ]
              : [label, RelativeTime(h, { key: rowId(row), props: { at: workedAt } })],
          ),
    );
}

function sessionCell<M>(h: Html.H<M>, { lastSession }: LocalWorkRow, compact: boolean) {
  const cell = h.span.key("session").class(overviewCell + "col-span-6");

  return !lastSession
    ? cell.class("hidden text-ink-muted @machines:block").children("—")
    : cell.children(
        !compact &&
          lastSession.title &&
          h.span
            .class("block wrap-anywhere @machines:truncate")
            .attr("title", lastSession.title)
            .children(lastSession.title),
        h.span
          .class("block text-[0.8125rem] text-ink-muted")
          .children(
            agentNames[lastSession.tool],
            " · ",
            RelativeTime(h, { key: lastSession.session, props: { at: lastSession.activeAt } }),
          ),
      );
}

export function localWorkRows<M>(
  h: Html.H<M>,
  page: LocalWorkPage,
  options: {
    readonly machines: ReadonlyMap<string, Machine>;
    readonly view: LocalWorkView;
    readonly phone: boolean;
    readonly simple: boolean;
    readonly layout: RepositoryLayout | null;
    readonly onVisibility: (edit: typeof GridEdit.cases.Hide.Type) => M;
    readonly menu: OpenContextMenu | null;
    readonly onChange: (change: ContextMenuChange) => M;
  },
) {
  const { view, phone, simple, menu, machines, onChange } = options;

  const selected = simple ? columns : shownColumns(columns, view);
  const showMachine = selected.some(({ column }) => column === "machine");

  const visible = phone
    ? selected.filter(({ column }) => column === "work" || (!simple && column === "session"))
    : selected;

  const target = page.rows.find((row) => rowId(row) === menu?.target);
  const warnings = new Map(page.warnings.map((warning) => [warning.machine, warning]));

  return ContextMenu(h, {
    key: "work",
    label: "Local work actions",
    open: target ? menu : null,
    onChange,
    sections: target
      ? [
          [
            {
              kind: "link",
              href: checkoutHref(target),
              label: "Open checkout",
              icon: h.span
                .class("contents")
                .attr("data-work-row", rowId(target))
                .children(Icon(h, FolderGit2)),
            },
            openInNewTab(h, checkoutHref(target)),
          ],
          target.lastSession
            ? [
                {
                  kind: "link",
                  href: AppRoute.Session.href({ params: { session: target.lastSession.session } }),
                  label: "Open last session in folder",
                  icon: Icon(h, MessageSquare),
                },
              ]
            : [],
          [visibilityAction(h, target.repository, options.layout, options.onVisibility)],
        ]
      : [],
    view: (area) =>
      h.div.class("@container overflow-hidden rounded-lg border border-line bg-surface").children(
        h.div
          .class(
            overviewRow("compact", "work") +
              " hidden! bg-surface-raised font-medium text-ink-muted @machines:grid!",
          )
          .children(
            h.span.children("Repo and branch"),
            visible.map(({ label }) => h.span.children(label)),
          ),
        h.ul
          .attr("aria-label", "Local work")
          .onMount(localWorkFocus())
          .class("border-t border-line")
          .children(
            page.rows.map((row) => {
              const machine = machines.get(row.machine);
              const name = machine ? machineLabel(machine) : "Unknown machine";
              const branch = row.kind === "stashes" ? "Stashes" : (row.branch ?? "Detached HEAD");

              const showFolder =
                row.duplicateBranch || (row.branch === null && row.kind !== "stashes");

              const warning = warnings.get(row.machine);
              const id = rowId(row);
              const readingId = `reading-${id}`;

              const reading = row.unavailableSinceRead
                ? h.span
                    .attr("id", readingId)
                    .class("block text-[0.8125rem] text-changes")
                    .children(
                      "Unavailable · Last read ",
                      RelativeTime(h, { key: id, props: { at: row.unavailableSinceRead } }),
                    )
                : warning &&
                  h.span
                    .attr("id", readingId)
                    .class("block text-[0.8125rem] text-ink-muted")
                    .children(
                      warning.readAt
                        ? [
                            "Machine status scan ",
                            RelativeTime(h, { key: id, props: { at: warning.readAt } }),
                          ]
                        : "Not read yet",
                    );

              const device = () => (machine ? MachineLabel(h, { key: id, machine }) : name);

              const identity = h.span
                .attr("data-work-row", id)
                .class(stackedNameCell + (!phone && showMachine ? "col-span-3" : "col-span-6"))
                .children(
                  phone
                    ? h.span
                        .class("flex flex-wrap items-center justify-between gap-x-2 wrap-anywhere")
                        .children(
                          h.span.class("font-semibold").children(row.label),
                          showMachine &&
                            h.span
                              .class("min-w-0 text-[0.8125rem] text-ink-muted")
                              .children(device()),
                        )
                    : h.span.class("block truncate font-semibold").children(row.label),
                  h.span
                    .class("flex min-w-0 items-center gap-1 text-[0.8125rem] text-ink-muted")
                    .children(
                      Icon(h, row.kind === "stashes" ? Archive : GitBranch, "size-3.5 shrink-0"),
                      h.span
                        .class(phone ? "min-w-0 font-mono wrap-anywhere" : "truncate font-mono")
                        .attr("title", branch)
                        .children(branch),
                      row.kind === "parked" && h.span.class("shrink-0").children("· parked"),
                    ),
                  showFolder &&
                    h.span
                      .class("block text-[0.8125rem] wrap-anywhere text-ink-muted")
                      .children(row.path),
                  (phone || !showMachine || row.unavailableSinceRead) && reading,
                );

              return OverviewRow(h, {
                id,
                ...((row.unavailableSinceRead || ((phone || !showMachine) && warning)) && {
                  describedBy: readingId,
                }),
                href: checkoutHref(row),
                label: [
                  row.label,
                  row.kind === "stashes" ? "Stashes in clone" : branch,
                  name,
                  ...(showFolder ? [row.path] : []),
                ].join(", "),
                identity,
                compact: !simple && view.compact,
                menu: { area },
                grid: "work",
                cells: visible.map(({ column }) => {
                  switch (column) {
                    case "machine":
                      return h.span
                        .key(column)
                        .class(
                          overviewCell + besideStackedName + "col-span-3 @max-machines:text-end",
                        )
                        .children(
                          h.span.class("block truncate").children(device()),
                          !row.unavailableSinceRead && reading,
                        );
                    case "work":
                      return status(h, row, simple ? "age" : "phrase");
                    case "session":
                      return sessionCell(h, row, view.compact);

                    default: {
                      const unexpected: never = column;

                      return unexpected;
                    }
                  }
                }),
              });
            }),
          ),
      ),
  });
}
