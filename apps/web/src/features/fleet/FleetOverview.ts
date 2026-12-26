import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Layers, Plus } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, currentSnapshot, fleetQuery } from "#/rpc/fleetQuery.ts";
import { HubRequestError } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { changedMenu, ContextMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import {
  defaultFleetView,
  FleetView,
  type FleetColumn,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { arrangeGroups, orderNotice } from "../groups/arrangeGroups.ts";
import { withBuiltInGroup } from "../groups/builtInGroup.ts";
import { GroupDialog, GroupDialogs, managingGroups } from "../groups/GroupDialogs.ts";
import {
  afterDrag,
  DragEvent,
  followDrag,
  holdsLiftedRow,
  GroupDrag,
  withDropTargets,
} from "../groups/groupDrag.ts";
import { memberWords } from "../groups/groupMembers.ts";
import { shownColumns } from "../overview/columnOrder.ts";
import { overviewFilterMenu, overviewViewMenu, ViewMenu } from "../overview/overviewMenus.ts";
import { ChosenGroup, groupChoices } from "../overview/overviewSections.ts";
import { OverviewTable } from "../overview/OverviewTable.ts";
import { addButtonClass, manageGroupsRef, OverviewToolbar } from "../overview/OverviewToolbar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { AnsweredSandboxes, connectedSandboxes } from "../settings/sandboxes/liveSandboxes.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage, usesCosts } from "../usage/recentCosts.ts";
import { UpdateAllAgents } from "./AgentUpdate.ts";
import { CloudSandboxes } from "./CloudSandboxes.ts";
import {
  countPassing,
  describeFleet,
  fleetSections,
  MachineFilter,
  type FleetSection,
} from "./fleetView.ts";
import { groupedMachines, machineGroupCommands } from "./machineGroupCommands.ts";
import { machineGroupMenu, machineMenu } from "./machineMenu.ts";
import { MachineRequest } from "./machineRequests.ts";
import { hasColumn, machineColumns, machineRow } from "./machineTable.ts";
import { machineMove, moveMachine, unfinishedMove } from "./moveMachine.ts";
import {
  choicesWithSandboxes,
  describeSandboxGroup,
  isActive,
  listSandboxes,
  sandboxGroup,
  sandboxesIndex,
  describeSandboxStatus,
} from "./sandboxGroup.ts";
import { isSandboxColumn } from "./sandboxRow.ts";
import { SaveMachine } from "./SaveMachine.ts";

import type { View } from "effect/ui";

import type { Hub } from "#/rpc/Hub.ts";

export const OverviewRoute = AppRoute.subset(["Fleet"]);
export type OverviewRoute = typeof OverviewRoute.Type;

const OpenMenu = Schema.Literals(["filter", "view"]);

const Message = UiSchema.TaggedEnum({
  ChoseGroup: { selection: Schema.NullOr(ChosenGroup) },
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  Filtered: { filters: Schema.Array(MachineFilter) },
  ShowedAll: {},
  ToggledMenu: { menu: OpenMenu, open: Schema.Boolean },
  ChangedView: { view: FleetView },
  FinishedSave: { state: SaveState },
  Folded: { folded: Schema.Boolean },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
  ReturnedToToolbar: {},
  ChangedActions: { change: ContextMenuChange },
  Dragged: { event: DragEvent },
  Arranged: { groupId: Schema.String, target: Schema.String },
  FinishedArranging: { state: SaveState },
  Moved: { machineId: Schema.String, groupId: Schema.NullOr(Schema.String) },
  FailedMove: { machine: Machine, error: HubRequestError },
  Requested: { request: MachineRequest },
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Machine search", "input");
const machineLinkRef = Html.ref("Listed machine", "a");

const focusMachine = (id: string) =>
  HtmlCommand.focus(machineLinkRef.at(id), ({ found }) =>
    found ? Component.noop : Message.RequestedSearch(),
  );

const filterLabels = {
  online: "Online",
  offline: "Offline",
  attention: "Needs attention",
} satisfies Record<MachineFilter, string>;

function narrow(route: OverviewRoute, search: Router.SearchPatch<OverviewRoute>) {
  return Router.patchSearch(AppRoute, route, search).pipe(Command.asNoop);
}

function savedView(preferences: AsyncResult.AsyncResult<Preferences, unknown>) {
  return AsyncResult.isSuccess(preferences) ? preferences.value.fleet : defaultFleetView;
}

function arrangedGroups(queries: {
  readonly fleet: Parameters<typeof currentFleet>[0];
  readonly sandboxes: Parameters<typeof connectedSandboxes>[0];
}) {
  const groups = currentFleet(queries.fleet)?.groups ?? [];
  const status = connectedSandboxes(queries.sandboxes);

  return status === null
    ? groups
    : withBuiltInGroup(groups, { group: sandboxGroup, before: status.before });
}

const usualColumns = 6;

const measuredWidths = [
  { container: "", table: "" },
  { container: "w-[calc(100%-144px)]", table: "w-[calc(100%+144px)]" },
  { container: "w-[calc(100%-288px)]", table: "w-[calc(100%+288px)]" },
] as const;

function measuredWidth(columns: number) {
  return measuredWidths[Math.max(0, columns - usualColumns)] ?? measuredWidths[2];
}

function addMachineLink(h: Html.H<Message>, labelClass = "") {
  return h.a
    .attr("href", AppRoute.Pair.href())
    .class(addButtonClass)
    .children(Icon(h, Plus), h.span.class(labelClass).children("Add machine"));
}

export const FleetOverview = Html.component({
  name: "FleetOverview",
  props: Schema.Struct({
    route: OverviewRoute,
    owner: Schema.NullOr(Schema.String),
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenMenu),
    folded: Schema.Boolean,
    dialog: Schema.NullOr(GroupDialog),
    actions: Schema.NullOr(OpenContextMenu),
    drag: Schema.NullOr(GroupDrag),
  }),
  message: Message,
  events: MachineRequest,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: fleetQuery,
    sandboxes: {
      query: AnsweredSandboxes,
      args: ({ props: { owner } }) => (owner === null ? undefined : {}),
    },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, shown }, queries }) =>
        owner !== null &&
        shown &&
        !AsyncResult.isInitial(queries.preferences) &&
        usesCosts(savedView(queries.preferences))
          ? recentUsage(owner, "machine")
          : undefined,
    },
  },
})
  .make({
    init: () => ({ menu: null, folded: false, dialog: null, actions: null, drag: null }),
    update: {
      ChoseGroup: ($, { selection }) =>
        $.run(narrow($.props.route, { group: selection ?? undefined })),
      Searched: ($, { search }) => $.run(narrow($.props.route, { q: search || undefined })),
      RequestedSearch: ($) =>
        $.run(HtmlCommand.focus(searchRef, () => Component.noop)).run(
          HtmlCommand.select(searchRef, () => Component.noop),
        ),
      ClearedSearch: ($) =>
        $.run(
          narrow($.props.route, { q: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      Filtered: ($, { filters }) =>
        $.run(narrow($.props.route, { filters: filters.length > 0 ? filters : undefined })),
      ShowedAll: ($) =>
        $.run(
          narrow($.props.route, { group: undefined, q: undefined, filters: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      ToggledMenu: ($, { menu, open }) =>
        $.evolve({ menu: (current) => (open ? menu : current === menu ? null : current) }),
      ChangedView: ($, { view }) => {
        const { grouped } = savedView($.queries.preferences);

        return $.run(
          Command.map(SavePreference.make({ patch: { fleet: view } }), (state) =>
            Message.FinishedSave({ state }),
          ),
          ...(grouped && !view.grouped ? [narrow($.props.route, { group: undefined })] : []),
        );
      },
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("fleet", state)),
      Folded: ($, { folded }) => $.evolve({ folded }),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      ReturnedToToolbar: ($) =>
        $.evolve({ dialog: null }).run(HtmlCommand.focus(manageGroupsRef, () => Component.noop)),
      ChangedActions: ($, { change }) => $.evolve({ actions: changedMenu(change) }),
      Dragged: ($, { event }) => $.evolve({ drag: afterDrag(event) }),
      Arranged: ($, move) =>
        $.evolve({ drag: null }).run(
          ...arrangeGroups(arrangedGroups($.queries), move, Message.FinishedArranging),
        ),
      FinishedArranging: ($, { state }) => $.send(ToastProvider, orderNotice(state)),
      Moved: ($, { machineId, groupId }) => {
        const machine = currentFleet($.queries.fleet)?.machines.find(({ id }) => id === machineId);
        const next = $.evolve({ drag: null });

        return !machine || machine.groupId === groupId
          ? next
          : next.send(ToastProvider, machineMove.cleared).run(
              moveMachine(machine, groupId, (error) => Message.FailedMove({ machine, error })),
              focusMachine(machine.id),
            );
      },
      FailedMove: ($, { machine, error }) =>
        $.send(ToastProvider, unfinishedMove(machine, error)).run(focusMachine(machine.id)),
      Requested: ($, { request }) => $.emit(request),
    },
    subscriptions: ({ props }) => [
      props.shown && HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { menu, folded, dialog, actions, drag }) => {
      const { sandboxes } = h.queries;
      const snapshot = currentSnapshot(h.queries.fleet);
      const readingSandboxes = h.props.owner !== null && AsyncResult.isInitial(sandboxes);

      const page = h.div.class(
        "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8",
        clearsAppHeader,
        holdsLiftedRow(drag),
      );

      const status = connectedSandboxes(sandboxes);

      const announcement = h.p
        .key("sandbox-status")
        .attr("role", "status")
        .class("sr-only")
        .children(describeSandboxStatus(status));

      if (snapshot === null || readingSandboxes) {
        return page.children(
          announcement,
          h.div.class("flex justify-end").children(addMachineLink(h)),
          waitingForHub(h, h.queries.fleet, "page"),
        );
      }

      const { fleet } = snapshot;

      const active = status !== null && isActive(status) ? status : null;
      const view = savedView(h.queries.preferences);
      const awake = status === null ? 0 : listSandboxes(status).awake.length;

      const offered = new Set(
        machineColumns
          .filter(
            (column) =>
              (active !== null && isSandboxColumn(column.column)) ||
              ((column.column !== "cost" || h.props.owner !== null) &&
                fleet.machines.some((machine) => hasColumn(machine, column))),
          )
          .map(({ column }) => column),
      );

      const offers = (column: FleetColumn) => offered.has(column);
      const columns = shownColumns(machineColumns, view).filter(({ column }) => offers(column));
      const sandboxColumns = columns.map(({ column }) => column);
      const changeView = (next: FleetView) => Message.ChangedView({ view: next });

      const toggleMenu = (name: typeof OpenMenu.Type) => (open: boolean) =>
        Message.ToggledMenu({ menu: name, open });

      if (fleet.machines.length === 0) {
        return page.children(
          announcement,
          h.div
            .class("mx-auto flex max-w-md flex-col items-center gap-4 py-24 text-center text-sm")
            .children(
              h.div
                .class("grid size-14 place-items-center rounded-xl bg-accent-soft text-accent-text")
                .children(Icon(h, Layers, "size-7")),
              h.h2.class("text-2xl font-semibold tracking-tight").children("No machines yet"),
              h.p
                .class("text-ink-muted")
                .children("Add a machine to see its status and repositories."),
              addMachineLink(h),
            ),
          active !== null &&
            h.div.class("@container space-y-2").children(
              h.div.class("flex justify-end").children(
                ViewMenu(h, {
                  view,
                  defaultView: defaultFleetView,
                  columns: machineColumns,
                  offers,
                  open: menu === "view",
                  onOpenChange: toggleMenu("view"),
                  onChange: changeView,
                }),
              ),
              CloudSandboxes(h, {
                key: "sandboxes",
                props: {
                  status: active,
                  search: "",
                  narrowed: false,
                  columns: sandboxColumns,
                  compact: view.compact,
                },
              }),
            ),
        );
      }

      const { route } = h.props;
      const machines = describeFleet(snapshot);
      const searchable = machines.length > 1 || active !== null;
      const search = (searchable && route.search.q) || "";
      const filters = (searchable && route.search.filters) || [];
      const costs = recentCosts(h.queries.usage);

      const width = measuredWidth(columns.length);

      const hasGroups = fleet.groups.length > 0;

      const machineChoices = groupChoices(fleet.groups, machines, {
        hideEmptyGroups: view.hideEmptyGroups,
        others: "Other machines",
      });

      const choices =
        active === null
          ? machineChoices
          : choicesWithSandboxes(machineChoices, {
              groups: fleet.groups,
              before: active.before,
              machines: machines.length,
              awake,
            });

      const chosenGroup = choices.find(
        ({ selection }) => selection !== null && selection === route.search.group,
      );

      const selection = chosenGroup?.selection ?? null;
      const sections = fleetSections(fleet, machines, { selection, search, filters, view, costs });
      const count = countPassing(fleet, machines, { selection, search });
      const found = sections.reduce((sum, { items }) => sum + items.length, 0);
      const narrowed = search.trim() !== "" || filters.length > 0;

      const onlySandboxes = selection === sandboxGroup.id;

      const foundSandboxes = active === null ? 0 : listSandboxes(active, search).total;

      const shownSandboxes =
        active !== null &&
        (onlySandboxes || (selection === null && filters.length === 0)) &&
        (search.trim() === "" || foundSandboxes > 0)
          ? {
              status: active,
              search,
              narrowed: narrowed || onlySandboxes,
              columns: sandboxColumns,
              compact: view.compact,
            }
          : null;

      const openedMachine = fleet.machines.find(({ id }) => id === actions?.target);
      const openedGroup = fleet.groups.find(({ id }) => id === actions?.target);

      const menuSections = openedMachine
        ? machineMenu(h, openedMachine, {
            href: AppRoute.Machine.href({ params: { machineId: openedMachine.id } }),
            groups: fleet.groups,
            send: (request) => Message.Requested({ request }),
            onMove: (groupId) => Message.Moved({ machineId: openedMachine.id, groupId }),
          })
        : openedGroup
          ? machineGroupMenu(h, {
              onEdit: Message.OpenedDialog({ dialog: { _tag: "Edit", group: openedGroup } }),
              onManage: Message.OpenedDialog({ dialog: { _tag: "Manage" } }),
            })
          : [];

      const grouped = view.grouped && hasGroups;

      const sectionTitle = ({ group }: FleetSection) =>
        group?.name ??
        (grouped && machineChoices.length > 0
          ? memberWords.machine.others
          : (chosenGroup?.label ?? "Machines"));

      const sectionsBefore = view.grouped
        ? sandboxesIndex(sections, fleet.groups, active?.before ?? null)
        : sections.length;

      return page.children(
        announcement,
        OverviewToolbar(h, {
          groups: {
            choices,
            saved: hasGroups,
            shown: view.grouped,
            selection,
            folded,
            onFold: (value) => Message.Folded({ folded: value }),
            onChoose: (chosen) => Message.ChoseGroup({ selection: chosen }),
            onManage: Message.OpenedDialog({
              dialog: managingGroups({ hasGroups }),
            }),
          },
          lead: UpdateAllAgents(h, { key: "updates", props: { fleet } }),
          find: searchable
            ? {
                inputRef: searchRef,
                label: "Search machines",
                value: search,
                onSearch: (text) => Message.Searched({ search: text }),
                onClear: Message.ClearedSearch(),
                filterMenu: overviewFilterMenu(h, {
                  legend: "Show machines that are",
                  filters: MachineFilter.literals.map((value) => ({
                    value,
                    label: filterLabels[value],
                    count: count(value),
                  })),
                  active: filters,
                  open: menu === "filter",
                  onOpenChange: toggleMenu("filter"),
                  onChange: (next) => Message.Filtered({ filters: next }),
                }),
              }
            : null,
          viewMenu: overviewViewMenu(h, {
            view,
            hasGroups,
            defaultView: defaultFleetView,
            columns: machineColumns,
            offers,
            open: menu === "view",
            onOpenChange: toggleMenu("view"),
            onChange: changeView,
          }),
          add: addMachineLink(h, "max-md:sr-only"),
        }),
        h.p
          .attr("role", "status")
          .class("sr-only")
          .children(
            narrowed &&
              (shownSandboxes !== null
                ? `${plural(found, "machine")} and ${plural(foundSandboxes, "sandbox", "sandboxes")} found`
                : `${plural(found, "machine")} found`),
          ),
        h.div
          .class("@container " + width.container)
          .onMount(
            followDrag<Message>({
              disabled: !grouped,
              holdsPage: false,
              onDrag: (event) => Message.Dragged({ event }),
              onMove: (machineId, groupId) => Message.Moved({ machineId, groupId }),
              onArrange: (groupId, target) => Message.Arranged({ groupId, target }),
            }),
          )
          .children(
            ContextMenu(h, {
              key: "machine-actions",
              label:
                "Actions for " +
                (openedGroup?.name ?? (openedMachine ? machineLabel(openedMachine) : "machine")),
              open: actions,
              sections: menuSections,
              onChange: (change) => Message.ChangedActions({ change }),
              view: (area) =>
                h.div.class("space-y-5 " + width.table).children(
                  (grouped ? withDropTargets(sections, fleet.groups, drag) : sections)
                    .map<View.Content<Message, Hub>>((section) =>
                      OverviewTable(h, {
                        kind: "machine",
                        section,
                        title: sectionTitle(section),
                        columns,
                        hasColumn: ({ machine }, column) => hasColumn(machine, column),
                        sort: view.sort,
                        defaultSort: defaultFleetView.sort,
                        menu: { area, drag },
                        row: (machine) =>
                          machineRow(h, machine, {
                            compact: view.compact,
                            live: h.props.shown,
                            columns,
                            costs,
                            menu: { area, drag, link: machineLinkRef },
                          }),
                        onSort: (sort) => changeView({ ...view, sort }),
                        onChooseMembers: (group) =>
                          Message.OpenedDialog({ dialog: { _tag: "Edit", group } }),
                      }),
                    )
                    .toSpliced(
                      sectionsBefore,
                      0,
                      ...(shownSandboxes === null
                        ? []
                        : [
                            CloudSandboxes(h, {
                              key: "sandboxes",
                              props: { ...shownSandboxes, ...(grouped && { drag }) },
                            }),
                          ]),
                    ),
                  sections.length === 0 &&
                    shownSandboxes === null &&
                    h.div
                      .class(
                        "flex flex-col items-center gap-3 rounded-xl border border-line bg-surface px-4 py-12 text-sm text-ink-muted",
                      )
                      .children(
                        "No machines match.",
                        Button(h, { onPress: Message.ShowedAll() }).children("Show all machines"),
                      ),
                ),
            }),
          ),
        GroupDialogs(h, {
          dialog,
          kind: "machine",
          groups: fleet.groups,
          builtIn: status === null ? undefined : describeSandboxGroup(status),
          members: groupedMachines(fleet),
          finished: Message.ReturnedToToolbar(),
          closedEditor: Message.ClosedDialog(),
        }),
      );
    },
  })
  .pipe(
    Component.provide([
      SavePreference.layer,
      ReadUsage.layer,
      AnsweredSandboxes.layer,
      SaveMachine.layer,
      machineGroupCommands,
    ]),
  );
