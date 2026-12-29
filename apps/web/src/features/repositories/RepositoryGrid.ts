import { HashMap, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Pin } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { keepsPlace } from "#/app/scrollPlace.ts";
import { LiveRuns, writeProblem } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { changedMenu, ContextMenu, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { notice } from "#/ui/notice.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { GridColumns } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { PullDialog } from "../actions/PullDialog.ts";
import { actionStart, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { afterDrag, dropGroup, GroupDrag, holdsLiftedRow } from "../groups/groupDrag.ts";
import { DeleteGroupDialog } from "./DeleteGroupDialog.ts";
import { FleetActions } from "./FleetActions.ts";
import { TrackGridDrag } from "./gridDrag.ts";
import { keepGridFocusVisible } from "./gridFocus.ts";
import { EditGrid, layoutFailure, gridLayout, GridOptions, type GridEdit } from "./gridLayout.ts";
import { gridMenu, menuTarget } from "./gridMenu.ts";
import {
  cellRef,
  choose,
  groupHeading,
  pinButton,
  GridDialog,
  GridMessage as Message,
} from "./gridMessages.ts";
import { GridSessions, sessionByFolder } from "./GridSessions.ts";
import { GroupDialog } from "./GroupDialog.ts";
import { machineHeadings, shownMachines } from "./machineColumns.ts";
import { originalFleet, gridAliases } from "./renamedRepositories.ts";
import { newGroupWith, RepositoryActionMenu } from "./RepositoryActionMenu.ts";
import { RepositoryActionDialog } from "./RepositoryActions.ts";
import { batchDialog } from "./repositoryBatch.ts";
import { groupSectionId, pinnedSectionId, sectionIdOf, visibleRows } from "./repositoryLayout.ts";
import { columnBackground, RepositoryRow } from "./RepositoryRow.ts";
import { EmptySection, landingClass, SectionHeader } from "./RepositorySection.ts";
import { RepositorySelection } from "./RepositorySelection.ts";
import { RescanFleet, rescanNotice } from "./rescanFleet.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";

export const GridEvents = {
  Selected: { selection: RepositorySelection },
  ResetFilters: { hidden: Schema.Boolean },
};

const Events = UiSchema.TaggedEnum(GridEvents);

const noRepositories = Html.ref("No repositories", "h2");
const noMatches = Html.ref("No repositories match", "p");
const grid = Html.ref("Repositories", "table");
const focusGrid = HtmlCommand.focus(grid, () => Component.noop);

const layoutChange = notice("repository-layout");

const saveLayout = (edit: typeof GridEdit.Type, fleet: (typeof GridOptions.Type)["fleet"]) =>
  EditGrid.make({ edit, ...gridAliases(fleet.repositories) }).pipe(
    Command.match({
      onSuccess: () => Message.Saved(),
      onFailure: (error) => Message.Failed({ error: layoutFailure(error) }),
    }),
  );

function emptyMessage(query: string, allHidden: boolean) {
  if (allHidden) {
    return "All repositories are hidden.";
  }

  return query.trim() === ""
    ? "No repositories match."
    : `No repositories match "${query.trim()}".`;
}

function managedSection(dialog: typeof GridDialog.Type) {
  switch (dialog.action) {
    case "Edit":
    case "Delete":
    case "Choose":
      return groupSectionId(dialog.group);
    case "SectionBatch":
      return dialog.section;

    case "Create":
    case "Pull":
    case "Clone":
    case "MachinePull":
      return null;

    default: {
      const _exhaustive: never = dialog;

      return _exhaustive;
    }
  }
}

export const RepositoryGrid = Html.component({
  name: "RepositoryGrid",
  props: Schema.Struct({
    ...GridOptions.fields,
    columns: GridColumns,
    selection: Schema.NullOr(RepositorySelection),
    admin: Schema.Boolean,
    sessionOwner: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({
    compact: Schema.NullOr(Schema.Boolean),
    drag: Schema.NullOr(GroupDrag),
    actions: Schema.NullOr(OpenContextMenu),
    dialog: Schema.NullOr(GridDialog),
    focusedPin: Schema.NullOr(RepositoryKey),
    moving: Schema.NullOr(RepositoryKey),
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    sessions: {
      query: GridSessions,
      args: ({ props }) => (props.sessionOwner ? { owner: props.sessionOwner } : undefined),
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
    init: () => ({
      compact: null,
      drag: null,
      actions: null,
      dialog: null,
      focusedPin: null,
      moving: null,
    }),
    onPropsChange: (next, prev) =>
      next.layout === prev.layout ? undefined : Message.ChangedSections({ previous: prev.layout }),
    update: {
      Selected: ($, { selection }) => $.emit(Events.Selected({ selection })),
      ChangedDensity: ($, { compact }) => $.evolve({ compact }),
      ResetFilters: ($, { hidden }) => $.emit(Events.ResetFilters({ hidden })),
      Navigated: ($, { selection }) => {
        if (selection === null) {
          return $.model;
        }

        const focused = $.run(HtmlCommand.focus(cellRef(selection), () => Component.noop));

        return $.props.selection === null ? focused : focused.emit(Events.Selected({ selection }));
      },
      Dragged: ($, { event }) => {
        const next = $.evolve({ drag: afterDrag(event) });

        const edit =
          event._tag === "Dropped"
            ? gridLayout($.props, $.model.drag).landing(event.to.list)
            : null;

        return edit === null
          ? next
          : next
              .evolve({ moving: edit._tag === "Drop" ? edit.repository.key : null })
              .send(ToastProvider, layoutChange.cleared)
              .run(saveLayout(edit, $.props.fleet));
      },
      ChangedActions: ($, { change }) => $.evolve({ actions: changedMenu(change) }),
      RequestedBatch: ($, { request }) =>
        $.evolve({ actions: null })
          .send(ToastProvider, actionStart.cleared)
          .run(startBatch(request)),
      Started: ($) => $.model,
      FailedToConfirm: ($, { error }) =>
        $.send(ToastProvider, actionStart.unfinished("fetch", writeProblem(error))),
      RequestedRescan: ($, { machineId }) =>
        $.evolve({ actions: null })
          .send(ToastProvider, rescanNotice.cleared)
          .run(
            RescanFleet.make({ target: { _tag: "Machine", machineId } }).pipe(
              Command.match({
                onSuccess: () => Message.RescanAccepted(),
                onFailure: (error) => Message.RescanFailed({ error }),
              }),
            ),
          ),
      RescanAccepted: ($) => $.send(ToastProvider, rescanNotice.confirmed("Rescan requested")),
      RescanFailed: ($, { error }) =>
        $.send(ToastProvider, rescanNotice.unfinished("rescan", writeProblem(error))),
      RequestedGroup: ($, { repository }) =>
        $.evolve({ actions: null, dialog: newGroupWith(repository) }),
      ChangedPinFocus: ($, { key }) => $.evolve({ focusedPin: key }),
      ChangedSections: ($, { previous }) => {
        const { moving, focusedPin } = $.model;
        const { fleet, layout } = $.props;
        const moved = fleet.repositories.find(({ key }) => key === (moving ?? focusedPin));

        if (!moved || sectionIdOf(previous, moved) === sectionIdOf(layout, moved)) {
          return $.model;
        }

        const { arrangement } = gridLayout($.props, null);

        if (!visibleRows(arrangement).includes(moved)) {
          return $.evolve({ focusedPin: null }).run(focusGrid);
        }

        const target =
          moving === null
            ? pinButton.at(moved.key)
            : cellRef({ repository: moved.key, machine: null });

        return $.run(HtmlCommand.focus(target, () => Component.noop));
      },
      ChangedLayout: ($, { edit }) =>
        $.evolve({ actions: null, moving: null })
          .send(ToastProvider, layoutChange.cleared)
          .run(saveLayout(edit, $.props.fleet)),
      Placed: ($, { edit }) =>
        $.evolve({ actions: null, moving: edit.key })
          .send(ToastProvider, layoutChange.cleared)
          .run(saveLayout(edit, $.props.fleet)),
      Saved: ($) => $.evolve({ moving: null }),
      Failed: ($, { error }) => $.send(ToastProvider, layoutChange.failed(error)),
      OpenedDialog: ($, { dialog }) => $.evolve({ actions: null, dialog }),
      ClosedDialog: ($) => {
        const closed = $.model.dialog;
        const next = $.evolve({ dialog: null });

        if (closed === null) {
          return next;
        }

        const { arrangement, allHidden } = gridLayout($.props, null);

        if (allHidden || arrangement.sections.length === 0) {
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

        if (closed.action === "MachinePull") {
          return next;
        }

        const section = arrangement.sections.find(({ id }) => id === managedSection(closed));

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
    view: (h, { drag, actions, dialog, compact }) => {
      const { fleet, live, layout, selection, admin, query } = h.props;

      const machines = shownMachines(fleet.machines, h.props.columns);

      const { arrangement, pinnable, landing, allHidden } = gridLayout(h.props, drag);
      const landingOn = landing(drag?.over ?? null) === null ? null : drag;
      const managed = dialog === null || dialog.action === "Choose" ? null : managedSection(dialog);
      const rows = visibleRows(arrangement);
      const rowIndexes = new Map(rows.map((repository, index) => [repository, index]));

      const sessions = h.props.sessionOwner
        ? sessionByFolder(AsyncResult.getOrElse(h.queries.sessions, () => null))
        : null;

      const compactColumns = compact === true && machines.length > 1 && !sessions;
      const headings = machineHeadings(machines.map(machineLabel));

      const runs = AsyncResult.isSuccess(h.queries.runs)
        ? h.queries.runs.value
        : { active: [], activeBatches: [], latest: [] };

      const searching = fleet.machines.some(({ lastDiscoveryAt }) => lastDiscoveryAt === null);

      const menu = gridMenu(h, h.props, arrangement.sections, actions?.target);

      return h.div.class("contents").children(
        fleet.repositories.length === 0 &&
          h.div.class("mx-auto max-w-md px-4 py-24 text-center").children(
            h.h2
              .ref(noRepositories)
              .attr("tabindex", "-1")
              .class("text-lg font-semibold")
              .children(searching ? "Waiting for the first scan" : "No repositories found"),
            !searching &&
              h.p
                .class("mt-2 text-sm text-ink-muted")
                .children(
                  admin
                    ? "Check which folders each machine scans."
                    : "Ask an admin to choose other folders in Fleet.",
                ),
            !searching &&
              admin &&
              h.ul.class("mt-4 space-y-2 text-sm").children(
                fleet.machines.map((machine) =>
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
        (allHidden || arrangement.sections.length === 0) &&
          fleet.repositories.length > 0 &&
          h.div
            .class("flex flex-col items-center gap-3 py-16 text-sm text-ink-muted")
            .children(
              h.p
                .ref(noMatches)
                .attrs({ tabindex: "-1", dir: "auto" })
                .class("max-w-full px-4 text-center wrap-anywhere")
                .children(emptyMessage(query, allHidden)),
              Button(h, { onPress: Message.ResetFilters({ hidden: allHidden }) }).children(
                allHidden ? "Show hidden repositories" : "Show all repositories",
              ),
            ),
        arrangement.sections.length === 0
          ? null
          : h.div
              .key("repository-grid")
              .attr(keepsPlace, "")
              .attr("data-preview-grid", "")
              .attrs({ "data-compact": compactColumns ? "" : undefined })
              .class(
                `relative min-h-[min(12rem,100dvh)] w-full max-xs:flex-[1_0_12rem] scroll-ps-[min(24rem,40%)] max-sm:scroll-ps-[7.75rem] overflow-auto rounded-lg border border-line bg-surface ${arrangement.headed ? "scroll-pt-[5.625rem]" : "scroll-pt-[3.0625rem]"}`,
              )
              .children(
                h.div
                  .class("pointer-events-none invisible absolute inset-x-0 h-0 overflow-hidden")
                  .onMount(
                    watchOverflow().pipe(
                      Mount.map((value) => Message.ChangedDensity({ compact: value })),
                    ),
                  )
                  .children(
                    h.div
                      .attr("data-measure", "")
                      .style({ "--machines": String(machines.length) })
                      .class(
                        "w-[calc(15rem+13rem*var(--machines))] max-sm:w-[calc(7.75rem+10rem*var(--machines))]",
                      ),
                  ),
                h.div
                  .class(holdsLiftedRow(drag))
                  .onMount(TrackGridDrag().pipe(Mount.map((event) => Message.Dragged({ event }))))
                  .children(
                    ContextMenu(h, {
                      key: "grid-actions",
                      label: menu.label,
                      open: actions,
                      sections: menu.sections,
                      onChange: (change) => Message.ChangedActions({ change }),
                      view: (area) =>
                        h.table
                          .ref(grid)
                          .onMount(keepGridFocusVisible())
                          .attr("tabindex", "-1")
                          .style({ "--machines": String(machines.length) })
                          .class(
                            "w-full border-separate border-spacing-0 text-sm",
                            compact === null && machines.length > 1 && !sessions && "opacity-0",
                          )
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
                                    "sticky start-0 top-0 z-[4] w-sm max-xs:start-auto border-e border-b border-line px-4 py-0 max-sm:px-1.5 text-start align-middle font-semibold",
                                    landingOn?.over === pinnedSectionId && pinnable
                                      ? landingClass
                                      : arrangement.headed
                                        ? "bg-surface"
                                        : "section-heading",
                                  )
                                  .attrs(pinnable ? dropGroup(pinnedSectionId, landingOn) : {})
                                  .children(
                                    pinnable
                                      ? h.span
                                          .class("flex items-center gap-2")
                                          .children(Icon(h, Pin, "text-accent"), "Pin to top")
                                      : "Repository",
                                  ),
                                machines.map((machine, index) =>
                                  h.th
                                    .key(machine.id)
                                    .attrs({
                                      scope: "col",
                                      title: compactColumns ? headings[index]?.full : undefined,
                                    })
                                    .class(
                                      "sticky top-0 z-[3] border-b border-line p-0 text-center align-middle font-normal " +
                                        (arrangement.headed
                                          ? columnBackground(machine)
                                          : "section-heading"),
                                    )
                                    .children(
                                      area(menuTarget.machine(machine.id)).children(
                                        FleetActions(h, {
                                          key: machine.id,
                                          props: {
                                            fleet,
                                            machine,
                                            live,
                                            columnName:
                                              headings[index]?.full ?? machineLabel(machine),
                                            ...(compactColumns && {
                                              heading:
                                                headings[index]?.short ?? machineLabel(machine),
                                            }),
                                          },
                                        }),
                                      ),
                                    ),
                                ),
                              ),
                            ),
                            arrangement.sections.map((arranged) => {
                              const { id, collapsed, repositories } = arranged;

                              return h.tbody
                                .key(id)
                                .attrs({ id, ...dropGroup(id, landingOn) })
                                .children(
                                  arrangement.headed &&
                                    SectionHeader(h, h.props, arranged, {
                                      machineCount: machines.length,
                                      area,
                                      drag,
                                      landing: landingOn?.over === id,
                                      managing: managed === id,
                                    }),
                                  !collapsed &&
                                    repositories.length === 0 &&
                                    EmptySection(h, arranged, machines.length + 1),
                                  !collapsed &&
                                    repositories.map((repository) =>
                                      RepositoryRow(h, {
                                        machines,
                                        actions: h.children.actions(repository.key),
                                        rows,
                                        row: rowIndexes.get(repository) ?? -1,
                                        repository,
                                        selection,
                                        runs,
                                        sessions,
                                        compact: compactColumns,
                                        pinned: layout.pinned.includes(repository.key),
                                        area,
                                        drag,
                                      }),
                                    ),
                                );
                            }),
                          ),
                    }),
                  ),
              ),
        dialog?.action === "Delete" &&
          DeleteGroupDialog(h, {
            key: dialog.group.id,
            props: { group: dialog.group, layout, ...gridAliases(fleet.repositories) },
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
        dialog?.action === "SectionBatch" &&
          batchDialog(h, {
            dialog: dialog.batch,
            fleet,
            title: dialog.title,
            keys: dialog.keys,
            close: () => Message.ClosedDialog(),
          }),
        dialog?.action === "MachinePull" &&
          PullDialog(h, {
            key: "pull",
            props: {
              fleet: originalFleet(fleet),
              scope: { _tag: "Machine", machineId: dialog.machineId },
            },
            onEmit: {
              Closed: () => Message.ClosedDialog(),
              Started: () => Message.ClosedDialog(),
            },
          }),
        dialog !== null &&
          "repository" in dialog &&
          RepositoryActionDialog(h, fleet, dialog, () => Message.ClosedDialog()),
      );
    },
  })
  .pipe(
    Component.provide(GridSessions.layer),
    Component.provide(EditGrid.layer),
    Component.provide(StartBatch.layer),
    Component.provide(RescanFleet.layer),
  );
