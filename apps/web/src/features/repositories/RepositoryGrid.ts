import { HashMap, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { keepsPlace } from "#/app/scrollPlace.ts";
import { LiveRuns } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { notice } from "#/ui/notice.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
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
import { groupSectionId, visibleRows } from "./repositoryLayout.ts";
import { columnBackground, RepositoryRow } from "./RepositoryRow.ts";
import { EmptySection, SectionHeader } from "./RepositorySection.ts";
import { RepositorySelection } from "./RepositorySelection.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";

export const GridEvents = {
  Selected: { selection: RepositorySelection },
  ShowedAll: {},
};

const Events = UiSchema.TaggedEnum(GridEvents);

const noRepositories = Html.ref("No repositories", "h2");
const noMatches = Html.ref("No repositories match", "p");
const grid = Html.ref("Repositories", "table");
const focusGrid = HtmlCommand.focus(grid, () => Component.noop);
const idle = { dragged: null, over: null };

const layoutChange = notice("repository-layout");

export const RepositoryGrid = Html.component({
  name: "RepositoryGrid",
  props: Schema.Struct({
    ...GridOptions.fields,
    selection: Schema.NullOr(RepositorySelection),
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    dragged: Schema.NullOr(Dragged),
    over: Schema.NullOr(Schema.String),
    dialog: Schema.NullOr(GridDialog),
    focusedPin: Schema.NullOr(RepositoryKey),
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: { runs: { query: LiveRuns, args: () => ({}) } },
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
    init: () => ({ ...idle, dialog: null, focusedPin: null }),
    onPropsChange: (next, prev) =>
      next.layout.pinned === prev.layout.pinned
        ? undefined
        : Message.ChangedPins({ previous: prev.layout.pinned }),
    update: {
      Selected: ($, { selection }) => $.emit(Events.Selected({ selection })),
      ShowedAll: ($) => $.emit(Events.ShowedAll()),
      Navigated: ($, { selection }) => {
        if (selection === null) {
          return $.model;
        }

        const focused = $.run(HtmlCommand.focus(cellRef(selection), () => Component.noop));

        return $.props.selection === null ? focused : focused.emit(Events.Selected({ selection }));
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
        $.evolve(idle)
          .send(ToastProvider, layoutChange.cleared)
          .run(
            EditGrid.make({ edit }).pipe(
              Command.match({
                onSuccess: () => Component.noop,
                onFailure: (error) => Message.Failed({ error: layoutFailure(error) }),
              }),
            ),
          ),
      Failed: ($, { error }) => $.send(ToastProvider, layoutChange.failed(error)),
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
              ? HtmlCommand.focus(noRepositories, () => Component.noop)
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
    view: (h, { dragged, over, dialog }) => {
      const { fleet, live, layout, selection, admin, query } = h.props;
      const { machines } = fleet;
      const { arrangement, dragging } = gridLayout(h.props, dragged);
      const rows = visibleRows(arrangement);

      const runs = AsyncResult.isSuccess(h.queries.runs)
        ? h.queries.runs.value
        : { active: [], activeBatches: [], latest: [] };

      const searching = machines.some(({ lastDiscoveryAt }) => lastDiscoveryAt === null);

      let row = 0;

      return h.div.class("contents").children(
        fleet.repositories.length === 0 &&
          h.div.class("mx-auto max-w-md px-4 py-24 text-center").children(
            h.h2
              .ref(noRepositories)
              .attr("tabindex", "-1")
              .class("text-lg font-semibold")
              .children(searching ? "Waiting for the first scan" : "No repositories found"),
            h.p
              .class("mt-2 text-sm text-ink-muted")
              .children(
                searching
                  ? "Repositories appear once an agent finishes searching its repository folders."
                  : admin
                    ? "No machine has a Git repository in the folders it searches."
                    : "No machine has a Git repository in the folders it searches. Ask an admin to choose other folders in Fleet.",
              ),
            !searching &&
              admin &&
              h.ul.class("mt-4 space-y-2 text-sm").children(
                machines.map((machine) =>
                  h.li.key(machine.id).children(
                    h.a
                      .attr(
                        "href",
                        AppRoute.Machine.href({
                          params: { machineId: machine.id },
                          search: { tab: "settings" },
                        }),
                      )
                      .class("font-medium text-accent-text hover:underline")
                      .children("Choose repository folders on ", machineLabel(machine)),
                  ),
                ),
              ),
          ),
        arrangement.sections.length === 0
          ? fleet.repositories.length > 0 &&
              h.div.class("flex flex-col items-center gap-3 py-16 text-sm text-ink-muted").children(
                h.p
                  .ref(noMatches)
                  .attrs({ tabindex: "-1", dir: "auto" })
                  .class("max-w-full px-4 text-center wrap-anywhere")
                  .children(
                    query.trim() === ""
                      ? "No repositories match."
                      : `No repositories match "${query.trim()}".`,
                  ),
                Button(h, { onPress: Message.ShowedAll() }).children("Show all repositories"),
              )
          : h.div
              .attr(keepsPlace, "")
              .class(
                `relative min-h-0 w-full max-w-repositories max-xs:flex-[1_0_12rem] scroll-ps-[min(24rem,40%)] max-sm:scroll-ps-[7.75rem] overflow-auto rounded-lg border border-line bg-surface ${arrangement.headed ? "scroll-pt-[5.625rem]" : "scroll-pt-[3.0625rem]"}`,
              )
              .children(
                h.table
                  .ref(grid)
                  .attr("tabindex", "-1")
                  .class("w-full border-separate border-spacing-0 text-sm")
                  .children(
                    h.caption
                      .class("sr-only")
                      .children(
                        "Repositories by machine. Choose a repository or a cell to see its details.",
                      ),
                    h.thead(
                      h.tr(
                        h.th
                          .attr("scope", "col")
                          .class(
                            `sticky start-0 top-0 z-[4] w-sm max-xs:start-auto border-e border-b border-line px-4 py-0 max-sm:px-1.5 text-start align-middle font-semibold ${arrangement.headed ? "bg-surface" : "section-heading"}`,
                          )
                          .children("Repository"),
                        machines.map((machine) =>
                          h.th
                            .key(machine.id)
                            .attr("scope", "col")
                            .class(
                              "sticky top-0 z-[3] border-b border-line p-0 text-center align-middle font-normal " +
                                (arrangement.headed
                                  ? columnBackground(machine)
                                  : "section-heading"),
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
  .pipe(Component.provide(EditGrid.layer));
