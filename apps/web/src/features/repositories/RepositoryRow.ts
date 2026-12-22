import { CircleDashed, Pin } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon, Icon } from "#/ui/Icon.ts";

import { RunActivity } from "../actions/RunActivity.ts";
import { activeCloneFor, activeRunOn, latestCloneFor } from "../actions/runLookup.ts";
import { CellContent } from "./CellContent.ts";
import { cellFor } from "./cellSummary.ts";
import {
  sessionLink,
  cellRef,
  dragType,
  focusRing,
  pinButton,
  GridMessage as Message,
} from "./gridMessages.ts";
import { HistoryCell } from "./HistoryCell.ts";
import { selectionKey } from "./RepositorySelection.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Fleet, Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import type { HistoryGrid } from "./repositoryHistory.ts";
import type { RepositorySelection } from "./RepositorySelection.ts";

type GridView = Html.H<typeof Message.Type>;

function MissingCell(h: GridView, repository: Repository, machine: Machine, runs: RunsSnapshot) {
  if (machine.lastDiscoveryAt === null) {
    return h.span.class("text-ink-muted italic").children("Not scanned");
  }

  const target = { machineId: machine.id, repositoryKey: repository.key };
  const cloning = activeCloneFor(runs, target);

  if (cloning !== undefined) {
    return h.span
      .class("w-full min-w-0 text-xs")
      .children(RunActivity(h, { run: cloning, layout: "Stacked", align: "Center" }));
  }

  const last = latestCloneFor(runs, target);

  if (last?.state._tag === "Finished" && last.state.outcome._tag !== "Succeeded") {
    return h.span.class("text-xs font-medium text-danger").children("Clone failed");
  }

  return [
    Icon(h, CircleDashed, "text-ink-muted/40"),
    h.span
      .class("sr-only")
      .children(
        machine.connection._tag === "Offline"
          ? "Not on this machine at the last scan"
          : "Not on this machine",
      ),
  ];
}

export function columnBackground(machine: Machine) {
  return machine.connection._tag === "Offline" ? "bg-canvas" : "bg-surface";
}

export function RepositoryRow<R>(
  h: GridView,
  options: {
    history: HistoryGrid;
    fleet: Fleet;
    actions: View.Child<typeof Message.Type, R> | null;
    rows: ReadonlyArray<Repository>;
    row: number;
    repository: Repository;
    selection: RepositorySelection | null;
    runs: RunsSnapshot;
    pinned: boolean;
    dragging: boolean;
  },
) {
  const { history, fleet, rows, row, repository, selection, runs, pinned, dragging } = options;
  const host = gitHost(repository.identity);

  const identity =
    repository.identity._tag === "Remote"
      ? `${repository.identity.host}/${repository.identity.path}`
      : host.name;

  const rowSelected = selection?.repository === repository.key && selection.machine === null;

  const cells = history?.rows.get(repository.key);
  const total = history?.totals.get(repository.key);

  function cellControl(column: number) {
    const target = { repository: repository.key, machine: fleet.machines[column - 1]?.id ?? null };

    const selected =
      selection?.repository === repository.key && selection.machine === target.machine;

    const entry = target.machine && cells?.get(target.machine);

    const control =
      entry && "session" in entry
        ? h.a
            .ref(sessionLink.at(selectionKey(target)))
            .attr("href", AppRoute.Session.href({ params: { session: entry.session } }))
        : h.button
            .ref(cellRef(target))
            .attr("type", "button")
            .on("click", Message.Selected({ selection: target }));

    return control
      .attrs({
        "data-cell": `${row}:${column}`,
        "data-selection": selectionKey(target),
        "aria-current": selected ? "true" : undefined,
      })
      .on(
        "keydown",
        ({ key }) => {
          let y = row;
          let x = column;

          switch (key) {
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

          return Message.Navigated({
            selection:
              next === undefined || x < 0 || x > fleet.machines.length
                ? null
                : {
                    repository: next.key,
                    machine: fleet.machines[x - 1]?.id ?? null,
                  },
          });
        },
        { preventDefault: true },
      );
  }

  return h.tr
    .key(repository.key)
    .class(`group/row ${dragging ? "opacity-50" : ""}`)
    .children(
      h.th
        .attr("scope", "row")
        .class(
          `sticky start-0 z-[1] h-px border-e border-b border-line p-0 text-start align-middle font-medium ${rowSelected ? "bg-accent-soft" : "bg-surface"}`,
        )
        .children(
          h.div
            .draggable(
              { [dragType]: repository.key, "text/plain": repository.label },
              { effectAllowed: "move" },
            )
            .on(
              "dragstart",
              Message.StartedDrag({ dragged: { _tag: "Repository", key: repository.key } }),
            )
            .on("dragend", Message.EndedDrag())
            .class(
              "flex h-full min-w-60 max-w-sm items-center gap-0.5 pe-2 max-sm:w-[7.75rem] max-sm:min-w-0 max-sm:pe-0",
            )
            .children(
              cellControl(0)
                .attr("title", identity)
                .class(
                  `group flex min-w-0 flex-1 items-center gap-2 self-stretch px-4 py-1 max-sm:px-1.5 text-start aria-[current=true]:text-accent-text ${rowSelected ? "outline-hidden" : focusRing}`,
                )
                .children(
                  HostIcon(h, host, "text-ink-muted max-sm:hidden"),
                  h.span
                    .class("grid min-w-0 grid-cols-[minmax(0,max-content)]")
                    .children(
                      h.span.class("truncate group-hover:underline").children(repository.label),
                      total &&
                        h.span
                          .class("truncate text-xs font-normal text-ink-muted tabular-nums")
                          .children(total),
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
      fleet.machines.map((machine, index) => {
        const entry = cells?.get(machine.id);
        const cell = cellFor(repository, machine.id);
        const offline = machine.connection._tag === "Offline";

        const background = rowSelected ? "bg-accent-soft" : columnBackground(machine);

        function content() {
          if (history && (cell || entry)) {
            return HistoryCell(h, history, entry, { missing: cell === null });
          }

          if (!cell) {
            return MissingCell(h, repository, machine, runs);
          }

          const active = activeRunOn(runs, cell.entries);

          return h.span.class("w-full min-w-0").children(
            CellContent(h, {
              cell,
              align: "Center",
              activity:
                active === undefined
                  ? null
                  : h.span.class("mt-0.5 block text-xs").children(
                      RunActivity(h, {
                        run: active,
                        layout: "Inline",
                        align: "Center",
                      }),
                    ),
            }),
          );
        }

        return h.td
          .key(machine.id)
          .class(
            `h-px border-b border-line p-0 align-middle ${history || cell === null || cell.problem === null ? background : "bg-danger-soft"}`,
          )
          .children(
            cellControl(index + 1)
              .class(
                `group flex h-full min-h-[3.375rem] w-52 max-sm:w-40 max-sm:px-2 min-w-full flex-col items-center justify-center px-3 py-2 ${history ? "text-start" : "text-center"} hover:bg-surface-raised ${focusRing} aria-[current=true]:ring-2 aria-[current=true]:ring-accent aria-[current=true]:ring-inset ${offline && !history ? "opacity-75" : ""}`,
              )
              .children(
                content(),
                !history &&
                  offline &&
                  h.span.class("sr-only").children(", last known state, machine offline"),
              ),
          );
      }),
    );
}
