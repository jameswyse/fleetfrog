import { Pin } from "lucide";

import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon, Icon } from "#/ui/Icon.ts";
import { rowOutline, stickyCellOutline } from "#/ui/rowHighlight.ts";

import { draggedClass, draggedItem, type GroupDrag } from "../groups/groupDrag.ts";
import { cellFor } from "./cellSummary.ts";
import { menuTarget } from "./gridMenu.ts";
import { cellRef, focusRing, pinButton, GridMessage as Message } from "./gridMessages.ts";
import { latestSession, sessionCell, type sessionByFolder } from "./GridSessions.ts";
import { machineCell } from "./machineCell.ts";
import { formerNames, rowKeys } from "./renamedRepositories.ts";
import { selectionKey } from "./RepositorySelection.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { MenuArea } from "#/ui/ContextMenu.ts";
import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryFleet } from "./repositoryFleet.ts";
import type { RepositorySelection } from "./RepositorySelection.ts";

type GridView = Html.H<typeof Message.Type>;

function absentMark(h: GridView, machine: Machine) {
  const label =
    machine.connection._tag === "Offline"
      ? "Not on this machine at the last scan"
      : "Not on this machine";

  return [
    h.span
      .attr("title", label)
      .class("size-3.5 rounded-full border-[1.5px] border-dashed border-ink-muted/40"),
    h.span.class("sr-only").children(label),
  ];
}

export function columnBackground(machine: Machine) {
  return machine.connection._tag === "Offline" ? "bg-canvas" : "bg-surface";
}

export function RepositoryRow<R>(
  h: GridView,
  options: {
    machines: RepositoryFleet["machines"];
    actions: View.Child<typeof Message.Type, R> | null;
    rows: ReadonlyArray<Repository>;
    row: number;
    repository: Repository;
    selection: RepositorySelection | null;
    runs: RunsSnapshot;
    sessions: ReturnType<typeof sessionByFolder> | null;
    compact: boolean;
    pinned: boolean;
    area: MenuArea<typeof Message.Type>;
    drag: GroupDrag | null;
  },
) {
  const { machines, rows, row, repository, selection, runs, pinned, area, drag } = options;
  const dragged = drag?.id === repository.key;
  const host = gitHost(repository.identity);
  const aliases = rowKeys(repository).slice(1);
  const previous = formerNames(repository).join(", ");

  const identity =
    repository.identity._tag === "Remote"
      ? `${repository.identity.host}/${repository.identity.path}`
      : host.name;

  const rowSelected = selection?.repository === repository.key && selection.machine === null;

  const moveFrom =
    (column: number) =>
    ({ key }: Html.KeyPayload) => {
      let y = row;
      let x = column;

      switch (key) {
        case "Home":
          x = 0;
          break;
        case "End":
          x = machines.length;
          break;
        case "ArrowUp":
          y--;
          break;
        case "ArrowDown":
          y++;
          break;
        case "ArrowLeft":
          x--;
          break;
        case "ArrowRight":
          x++;
          break;
        default:
          return undefined;
      }

      const next = rows[y];

      if (!next || x < 0 || x > machines.length) {
        return Message.Navigated({ selection: null });
      }

      const machine = machines[x - 1]?.id ?? null;

      const session =
        machine && options.sessions
          ? latestSession(options.sessions, cellFor(next, machine)?.entries ?? [])
          : undefined;

      return Message.Navigated({
        selection: { repository: next.key, machine, ...(session && { path: session.folder }) },
      });
    };

  function cellButton(column: number, path?: string) {
    const target = { repository: repository.key, machine: machines[column - 1]?.id ?? null };

    const selected =
      selection?.repository === repository.key && selection.machine === target.machine;

    return h.button
      .ref(cellRef(target))
      .attrs({
        type: "button",
        "data-cell": `${row}:${column}`,
        "data-selection": selectionKey(target),
        "data-aliases": aliases.length
          ? aliases.map((key) => selectionKey({ ...target, repository: key })).join(" ")
          : undefined,
        "aria-current": selected ? "true" : undefined,
      })
      .on("click", Message.Selected({ selection: path ? { ...target, path } : target }));
  }

  return h.tr
    .key(repository.key)
    .class("group/row " + rowOutline)
    .children(
      h.th
        .attr("scope", "row")
        .class(
          `${stickyCellOutline}sticky start-0 h-px max-xs:start-auto border-e border-line p-0 text-start align-middle font-medium ${dragged ? "z-10" : "z-[1]"} ${rowSelected ? "bg-accent-soft" : "bg-surface group-hover/row:bg-row-hover group-has-focus-visible/row:bg-row-hover"}`,
        )
        .children(
          area(menuTarget.repository(repository.key))
            .on("keydown", moveFrom(0), { preventDefault: true })
            .class(
              "flex h-full min-w-60 max-w-sm items-center gap-0.5 pe-2 max-sm:w-[7.75rem] max-sm:min-w-0 max-sm:pe-0",
            )
            .children(
              cellButton(0)
                .attrs({ title: identity, ...draggedItem(repository.key) })
                .class(
                  `group flex min-w-0 flex-1 items-center gap-2 self-stretch px-4 py-1 max-sm:px-1.5 text-start aria-[current=true]:text-accent-text ${focusRing}`,
                  dragged && draggedClass,
                )
                .children(
                  HostIcon(h, host, "text-ink-muted max-sm:hidden"),
                  h.span
                    .class("grid min-w-0 grid-cols-[minmax(0,max-content)]")
                    .children(
                      h.span
                        .attr("data-select-label", "")
                        .class(
                          "pointer-fine:select-text group-hover:underline max-sm:line-clamp-2 max-sm:wrap-anywhere sm:truncate",
                        )
                        .children(repository.label),
                      previous &&
                        h.span
                          .class("line-clamp-2 text-xs font-normal wrap-anywhere text-ink-muted")
                          .attr("title", previous)
                          .children(`Formerly ${previous}`),
                    ),
                ),
              h.button
                .ref(pinButton.at(repository.key))
                .on("focus", ({ focusVisible }) =>
                  Message.ChangedPinFocus({ key: focusVisible ? repository.key : null }),
                )
                .on("keydown", Message.ChangedPinFocus({ key: repository.key }))
                .on("blur", Message.ChangedPinFocus({ key: null }))
                .attrs({
                  type: "button",
                  "aria-label": `Pin ${repository.label}`,
                  "aria-pressed": pinned ? "true" : "false",
                  title: pinned ? "Unpin" : "Pin to top",
                })
                .on(
                  "click",
                  Message.ChangedLayout({
                    edit: { _tag: "Pin", key: repository.key, pinned: !pinned },
                  }),
                )
                .class(
                  "grid size-8 max-sm:hidden shrink-0 place-items-center rounded-md text-ink-muted opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:bg-surface-raised hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100",
                )
                .children(Icon(h, Pin, pinned ? "size-4 fill-current" : "size-4")),
              options.actions,
            ),
        ),
      machines.map((machine, index) => {
        const cell = cellFor(repository, machine.id);

        const session =
          cell && options.sessions ? latestSession(options.sessions, cell.entries) : undefined;

        const offline = machine.connection._tag === "Offline";

        const background = rowSelected
          ? "bg-accent-soft"
          : columnBackground(machine) +
            " group-hover/row:bg-row-hover group-has-focus-visible/row:bg-row-hover";

        return h.td
          .key(machine.id)
          .class(
            `h-px p-0 align-middle ${cell === null || cell.problem === null ? background : "bg-danger-soft"}`,
          )
          .children(
            cellButton(index + 1, session?.folder)
              .on("keydown", moveFrom(index + 1), { preventDefault: true })
              .class(
                `flex h-full min-h-[3.375rem] w-52 max-sm:w-40 max-sm:px-2 min-w-full flex-col items-center justify-center px-3 py-2 text-center hover:bg-surface-raised ${focusRing} aria-[current=true]:ring-2 aria-[current=true]:ring-accent aria-[current=true]:ring-inset aria-[current=true]:focus-visible:ring-4 ${offline ? "opacity-75" : ""}`,
              )
              .children(
                cell && options.sessions
                  ? sessionCell(h, options.sessions, cell.entries, session)
                  : machineCell(h, {
                      repository,
                      machine,
                      runs,
                      align: "Center",
                      compact: options.compact,
                      absent: absentMark(h, machine),
                    }),
                offline && h.span.class("sr-only").children(", last known state, machine offline"),
              ),
          );
      }),
    );
}
