import { HashMap, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { LiveRuns } from "#/rpc/Hub.ts";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { DeleteGroupDialog } from "./DeleteGroupDialog.ts";
import { FleetActions } from "./FleetActions.ts";
import {
  Dragged,
  dropEdit,
  EditGrid,
  layoutFailure,
  gridLayout,
  GridOptions,
} from "./gridLayout.ts";
import {
  cellRef,
  choose,
  groupHeading,
  pinButton,
  GridDialog,
  dragType,
  GridMessage as Message,
} from "./gridMessages.ts";
import { GroupDialog } from "./GroupDialog.ts";
import { RepositoryActionMenu } from "./RepositoryActionMenu.ts";
import { RepositoryActionDialog } from "./RepositoryActions.ts";
import { historyGrid, ReadRepositoryHistory, visibleHistoryGrid } from "./repositoryHistory.ts";
import { groupSectionId, visibleRows } from "./repositoryLayout.ts";
import { columnBackground, RepositoryRow } from "./RepositoryRow.ts";
import { EmptySection, SectionHeader } from "./RepositorySection.ts";
import { RepositorySelection } from "./RepositorySelection.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";

export const GridEvents = {
  Selected: { selection: RepositorySelection, history: Schema.Literals(["push", "replace"]) },
};

const Events = UiSchema.TaggedEnum(GridEvents);

const firstScan = Html.ref("Waiting for the first scan", "h2");
const noMatches = Html.ref("No repositories match", "p");

const captions = {
  git: "Repositories by machine. Choose a repository or a cell to see its details.",
  activity: "Repositories by machine, latest session first. Choose a session to read it.",
  usage:
    "Repositories by machine, highest cost first. Estimates in US dollars at API list prices for the last 30 days.",
};

const grid = Html.ref("Repositories", "table");
const focusGrid = HtmlCommand.focus(grid, () => Component.noop);
const idle = { dragged: null, over: null };

export const RepositoryGrid = Html.component({
  name: "RepositoryGrid",
  props: Schema.Struct({ ...GridOptions.fields, selection: Schema.NullOr(RepositorySelection) }),
  model: Schema.Struct({
    dragged: Schema.NullOr(Dragged),
    over: Schema.NullOr(Schema.String),
    dialog: Schema.NullOr(GridDialog),
    focusedPin: Schema.NullOr(RepositoryKey),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    history: {
      query: ReadRepositoryHistory,
      dropPrevious: true,
      args: ({ props: { history } }) =>
        history && history.mode !== "git"
          ? { owner: history.owner, mode: history.mode }
          : undefined,
    },
    runs: { query: LiveRuns, args: () => ({}) },
  },
  children: ({ props: { fleet }, model: { dialog } }) => {
    const repositories = HashMap.fromIterable<string, Repository>(
      fleet.repositories.map((repository) => [repository.key, repository]),
    );

    return {
      actions: Component.childMany(RepositoryActionMenu, {
        keys: [...HashMap.keys(repositories)],
        onEmit: { Opened: Message.OpenedDialog },
        props: (key) => ({
          fleet,
          active: dialog !== null && "repository" in dialog && dialog.repository === key,
          repository: HashMap.getUnsafe(repositories, key),
        }),
      }),
    };
  },
})
  .make({
    init: () => ({ ...idle, dialog: null, error: null, focusedPin: null }),
    onPropsChange: (next, prev) =>
      next.layout.pinned === prev.layout.pinned
        ? undefined
        : Message.ChangedPins({ previous: prev.layout.pinned }),
    update: {
      Selected: ($, { selection }) => $.emit(Events.Selected({ selection, history: "push" })),
      Navigated: ($, { selection }) => {
        if (selection === null) {
          return $.model;
        }

        const focused = $.run(HtmlCommand.focus(cellRef(selection), () => Component.noop));

        return $.props.selection === null
          ? focused
          : focused.emit(Events.Selected({ selection, history: "replace" }));
      },
      StartedDrag: ($, { dragged }) => $.evolve({ dragged, over: null }),
      EnteredSection: ($, { id }) => $.evolve({ over: id }),
      EndedDrag: ($) => $.evolve(idle),
      ChangedPinFocus: ($, { key }) => $.evolve({ focusedPin: key }),
      ChangedPins: ($, { previous }) => {
        const key = $.model.focusedPin;

        if (key === null || previous.includes(key) === $.props.layout.pinned.includes(key)) {
          return $.model;
        }

        const { arrangement } = gridLayout($.props, null);

        return visibleRows(arrangement).some((row) => row.key === key)
          ? $.run(HtmlCommand.focus(pinButton.at(key), () => Component.noop))
          : $.evolve({ focusedPin: null }).run(focusGrid);
      },
      ChangedLayout: ($, { edit }) =>
        $.evolve({ ...idle, error: null }).run(
          EditGrid.make({ edit }).pipe(
            Command.match({
              onSuccess: () => Component.noop,
              onFailure: (error) => Message.Failed({ error: layoutFailure(error) }),
            }),
          ),
        ),
      Failed: ($, { error }) => $.evolve({ error }),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => {
        const closed = $.model.dialog;
        const next = $.evolve({ dialog: null });

        if (closed === null) {
          return next;
        }

        const { arrangement } = gridLayout($.props, null);

        if (arrangement.sections.length === 0) {
          return next.run(
            $.props.fleet.repositories.length === 0
              ? HtmlCommand.focus(firstScan, () => Component.noop)
              : HtmlCommand.focus(noMatches, () => Component.noop),
          );
        }

        if ("repository" in closed) {
          const visible = visibleRows(arrangement).some(({ key }) => key === closed.repository);

          return visible ? next : next.run(focusGrid);
        }

        const section = arrangement.sections.find(({ id }) => id === groupSectionId(closed.group));

        if (!section) {
          return next.run(focusGrid);
        }

        if (closed.action !== "Choose") {
          return next;
        }

        const target =
          !section.collapsed && section.repositories.length === 0 ? choose : groupHeading;

        return next.run(HtmlCommand.focus(target.at(closed.group.id), () => Component.noop));
      },
    },
    view: (h, { dragged, over, dialog, error }) => {
      const { fleet, live, layout, selection } = h.props;
      const { machines } = fleet;
      const summary = historyGrid(h.props, h.queries.history);
      const { arrangement, dragging } = gridLayout(h.props, dragged, summary?.rank);
      const rows = visibleRows(arrangement);
      const history = visibleHistoryGrid(summary, rows);

      const runs = AsyncResult.isSuccess(h.queries.runs)
        ? h.queries.runs.value
        : { active: [], activeBatches: [], latest: [] };

      let row = 0;

      return h.div.class("contents").children(
        error !== null && h.p.attr("role", "alert").class("text-sm text-danger").children(error),
        fleet.repositories.length === 0 &&
          h.div
            .class("mx-auto max-w-md px-4 py-24 text-center")
            .children(
              h.h2
                .ref(firstScan)
                .attr("tabindex", "-1")
                .class("text-lg font-semibold")
                .children("Waiting for the first scan"),
              h.p
                .class("mt-2 text-sm text-ink-muted")
                .children(
                  "Repositories appear once an agent finishes searching its repository folders.",
                ),
            ),
        arrangement.sections.length === 0
          ? fleet.repositories.length > 0 &&
              h.p
                .ref(noMatches)
                .attr("tabindex", "-1")
                .class("py-16 text-center text-sm text-ink-muted")
                .children("No repositories match.")
          : h.div
              .class(
                `relative min-h-0 w-full max-w-repositories scroll-ps-[min(24rem,40%)] max-sm:scroll-ps-[7.75rem] overflow-auto [overflow-anchor:none] rounded-lg border border-line bg-surface ${arrangement.headed ? "scroll-pt-[5.625rem]" : "scroll-pt-[3.0625rem]"}`,
              )
              .children(
                h.table
                  .ref(grid)
                  .attr("tabindex", "-1")
                  .class("w-full border-separate border-spacing-0 text-sm")
                  .children(
                    h.caption.class("sr-only").children(captions[history?.mode ?? "git"]),
                    h.thead(
                      h.tr(
                        h.th
                          .attr("scope", "col")
                          .class(
                            "sticky start-0 top-0 z-[4] w-sm border-e border-b border-line bg-surface px-4 py-0 max-sm:px-1.5 text-start align-middle font-semibold",
                          )
                          .children(
                            history?.mode === "usage"
                              ? [
                                  h.span.class("sr-only").children("Repository, "),
                                  h.span.class("block text-xs").children("Last 30 days"),
                                  h.span
                                    .class(
                                      "block text-xs font-normal leading-[0.875rem] text-ink-muted",
                                    )
                                    .children("Estimates at API list prices"),
                                ]
                              : "Repository",
                          ),
                        machines.map((machine) =>
                          h.th
                            .key(machine.id)
                            .attr("scope", "col")
                            .class(
                              "sticky top-0 z-[3] border-b border-line p-0 text-center align-middle font-normal " +
                                columnBackground(machine),
                            )
                            .children(
                              FleetActions(h, { key: machine.id, props: { fleet, machine, live } }),
                            ),
                        ),
                      ),
                    ),
                    arrangement.sections.map((arranged) => {
                      const { id, collapsed, repositories } = arranged;
                      const edit = dropEdit(layout, dragged, dragging, arranged);
                      const state = edit === null ? "Idle" : over === id ? "Over" : "Available";
                      const body = h.tbody.key(id).attr("id", id);

                      const target =
                        edit === null
                          ? body
                          : body
                              .dropTarget({ accepts: [dragType], dropEffect: "move" })
                              .on("dragenter", Message.EnteredSection({ id }))
                              .on("dragleave", Message.EnteredSection({ id: null }))
                              .on("drop", Message.ChangedLayout({ edit }));

                      return target.children(
                        arrangement.headed &&
                          SectionHeader(
                            h,
                            h.props,
                            arranged,
                            state,
                            dialog?.action === "Edit" || dialog?.action === "Delete"
                              ? dialog.group.id
                              : undefined,
                          ),
                        !collapsed &&
                          repositories.length === 0 &&
                          EmptySection(h, arranged, machines.length + 1),
                        !collapsed &&
                          repositories.map((repository) =>
                            RepositoryRow(h, {
                              fleet,
                              history,
                              actions: h.children.actions(repository.key),
                              rows,
                              row: row++,
                              repository,
                              selection,
                              runs,
                              pinned: layout.pinned.includes(repository.key),
                              dragging: dragging === repository,
                            }),
                          ),
                      );
                    }),
                  ),
              ),
        h.div
          .attr("role", "status")
          .class("-mt-2 h-6 shrink-0 overflow-auto text-xs text-ink-muted")
          .children(
            h.span.class(history?.counting ? "" : "sr-only").children(history?.status ?? ""),
            history?.omitted && "See Sessions for past checkouts.",
          ),
        dialog?.action === "Delete" &&
          DeleteGroupDialog(h, {
            key: dialog.group.id,
            props: { group: dialog.group, layout },
            onEmit: { Closed: () => Message.ClosedDialog() },
          }),
        (dialog?.action === "Edit" || dialog?.action === "Choose") &&
          GroupDialog(h, {
            key: dialog.group.id,
            props: {
              repositories: fleet.repositories,
              id: dialog.group.id,
              name: dialog.group.name,
              initialMembers: dialog.group.repositories,
            },
            onEmit: { Closed: () => Message.ClosedDialog() },
          }),
        dialog !== null &&
          "repository" in dialog &&
          RepositoryActionDialog(h, fleet, dialog, () => Message.ClosedDialog()),
      );
    },
  })
  .pipe(Component.provide([EditGrid.layer, ReadRepositoryHistory.layer]));
