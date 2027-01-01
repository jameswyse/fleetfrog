import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ChartColumn, Layers, Plus } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, currentSnapshot, fleetQuery } from "#/rpc/fleetQuery.ts";
import { HubRequestError } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { changedMenu, ContextMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { keepRowFocus } from "#/ui/keepRowFocus.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import {
  defaultFleetView,
  FleetView,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { alertsQuery, currentAlerts } from "../alerts/liveAlerts.ts";
import { arrangeGroups, orderNotice } from "../groups/arrangeGroups.ts";
import { withBuiltInGroup } from "../groups/builtInGroup.ts";
import { ArrangeGroups } from "../groups/groupCommands.ts";
import { GroupDialog } from "../groups/groupDraft.ts";
import {
  afterDrag,
  DragEvent,
  followDrag,
  holdsLiftedRow,
  GroupDrag,
  withDropTargets,
} from "../groups/groupDrag.ts";
import { memberWords } from "../groups/groupMembers.ts";
import { groupPreview, MachineOptions } from "../groups/GroupOptions.ts";
import { shownColumns } from "../overview/columnOrder.ts";
import { FilterBar } from "../overview/filters/FilterBar.ts";
import { RowHeightButtons } from "../overview/LayoutButtons.ts";
import { addButtonClass, toolClass } from "../overview/overviewMenus.ts";
import { searchButton, toolbarSearch } from "../overview/overviewSearch.ts";
import { groupChoices } from "../overview/overviewSections.ts";
import { OverviewTable } from "../overview/OverviewTable.ts";
import { PhoneView, rememberDetails, watchPhoneView } from "../overview/phoneDetails.ts";
import { viewButton, viewTrigger } from "../overview/ViewDialog.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { AnsweredSandboxes, connectedSandboxes } from "../settings/sandboxes/liveSandboxes.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage, usesCosts } from "../usage/recentCosts.ts";
import { UpdateAllAgents } from "./AgentUpdate.ts";
import { CloudSandboxes } from "./CloudSandboxes.ts";
import { fleetFilters, FleetPatch, noFilters } from "./fleetFilters.ts";
import { FleetStats } from "./FleetStats.ts";
import { countPassing, describeFleet, fleetSections, type FleetSection } from "./fleetView.ts";
import { groupedMachines, machineGroupCommands, previewFleet } from "./machineGroupCommands.ts";
import { machineGroupMenu, machineMenu } from "./machineMenu.ts";
import { MachineRequest } from "./machineRequests.ts";
import { hasColumn, machineColumns, machineRow, offeredMachineColumns } from "./machineTable.ts";
import { machineMove, moveMachine, unfinishedMove } from "./moveMachine.ts";
import {
  choicesWithSandboxes,
  describeSandboxGroup,
  isActive,
  awakeCount,
  listSandboxes,
  sandboxGroup,
  sandboxesIndex,
  describeSandboxStatus,
} from "./sandboxGroup.ts";
import { SaveMachine } from "./SaveMachine.ts";

import type { View } from "effect/ui";

import type { Hub } from "#/rpc/Hub.ts";

export const OverviewRoute = AppRoute.subset(["Fleet"]);
export type OverviewRoute = typeof OverviewRoute.Type;

const Message = UiSchema.TaggedEnum({
  Resized: PhoneView.fields,
  Searched: { search: Schema.String },
  RequestedSearch: {},
  SearchFocused: { focused: Schema.Boolean },
  ClosedSearch: {},
  ClearedSearch: {},
  Filtered: { patch: FleetPatch, focusView: Schema.Boolean },
  ShowedAll: {},
  Previewed: { preview: groupPreview(FleetView) },
  ChangedView: { view: FleetView, details: Schema.optionalKey(Schema.Boolean) },
  LeftOverview: {},
  FinishedSave: { state: SaveState },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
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
  {
    container: "w-[calc(100%-288px)] md:w-[calc(100%-432px)]",
    table: "w-[calc(100%+288px)] md:w-[calc(100%+432px)]",
  },
] as const;

function measuredWidth(columns: number) {
  return measuredWidths[Math.max(0, columns - usualColumns)] ?? measuredWidths[3];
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
    searchFocused: Schema.Boolean,
    ...PhoneView.fields,
    viewing: groupPreview(FleetView),
    statsEntrance: Schema.Literals(["ready", "playing", "done"]),
    dialog: Schema.NullOr(GroupDialog),
    actions: Schema.NullOr(OpenContextMenu),
    drag: Schema.NullOr(GroupDrag),
  }),
  message: Message,
  events: MachineRequest,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: fleetQuery,
    alerts: alertsQuery,
    sandboxes: {
      query: AnsweredSandboxes,
      args: ({ props: { owner } }) => (owner === null ? undefined : {}),
    },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, shown }, queries, model }) => {
        if (owner === null || !shown || AsyncResult.isInitial(queries.preferences)) {
          return undefined;
        }

        const view = model.viewing?.view ?? savedView(queries.preferences);
        const simple = model.phone && !(model.viewing?.details ?? model.details);
        const needsCost = simple ? view.sort?.by === "cost" : usesCosts(view);

        return needsCost ? recentUsage(owner, "machine") : undefined;
      },
    },
  },
})
  .make({
    init: () => ({
      searchFocused: false,
      statsEntrance: "ready",
      phone: false,
      details: false,
      viewing: null,
      dialog: null,
      actions: null,
      drag: null,
    }),
    onPropsChange: ({ shown }, previous) =>
      previous.shown && !shown ? Message.LeftOverview() : undefined,
    update: {
      LeftOverview: ($) =>
        $.evolve({
          statsEntrance: $.model.statsEntrance === "playing" ? "done" : $.model.statsEntrance,
        }),
      Resized: ($, { phone, details }) => $.evolve({ phone, details }),
      Searched: ($, { search }) => $.run(narrow($.props.route, { q: search || undefined })),
      SearchFocused: ($, { focused }) => $.evolve({ searchFocused: focused }),
      ClosedSearch: ($) =>
        $.evolve({ searchFocused: false }).run(
          HtmlCommand.focus(searchButton, () => Component.noop),
        ),
      RequestedSearch: ($) =>
        $.evolve({ searchFocused: true })
          .run(HtmlCommand.focus(searchRef, () => Component.noop))
          .run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) =>
        $.evolve({ searchFocused: true }).run(
          narrow($.props.route, { q: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      Filtered: ($, { patch, focusView }) =>
        $.run(
          narrow($.props.route, patch),
          ...(focusView ? [HtmlCommand.focus(viewTrigger, () => Component.noop)] : []),
        ),
      ShowedAll: ($) =>
        $.evolve({ searchFocused: true }).run(
          narrow($.props.route, { ...noFilters, q: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      Previewed: ($, { preview }) => $.evolve({ viewing: preview }),
      ChangedView: ($, { view, details = $.model.details }) => {
        const saved = savedView($.queries.preferences);
        const { grouped, showStats } = saved;

        const statsEntrance =
          $.model.statsEntrance === "ready" && view.showStats && !showStats
            ? "playing"
            : $.model.statsEntrance === "playing"
              ? "done"
              : $.model.statsEntrance;

        const next = $.evolve({ viewing: null, dialog: null, details, statsEntrance }).run(
          ...rememberDetails("fleet", { current: $.model.details, details }),
        );

        return Equal.equals(view, saved)
          ? next
          : next.run(
              Command.map(saveView($.queries.preferences, "fleet", view), (state) =>
                Message.FinishedSave({ state }),
              ),
              ...(grouped && !view.grouped ? [narrow($.props.route, { group: undefined })] : []),
            );
      },
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("fleet", state)),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null, viewing: null }),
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
      watchPhoneView("fleet", Message.Resized),
      props.shown && HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { searchFocused, phone, details, viewing, dialog, actions, drag, statsEntrance }) => {
      const { sandboxes } = h.queries;
      const source = currentSnapshot(h.queries.fleet);
      const snapshot = source && { ...source, fleet: previewFleet(source.fleet, viewing?.groups) };
      const readingSandboxes = h.props.owner !== null && AsyncResult.isInitial(sandboxes);

      const page = h.div.class(
        "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8",
        clearsAppHeader,
        holdsLiftedRow(drag),
      );

      const currentStatus = connectedSandboxes(sandboxes);

      const status =
        currentStatus && viewing?.groups.sandboxesBefore !== undefined
          ? {
              ...currentStatus,
              before:
                viewing.groups.sandboxesBefore === null
                  ? null
                  : MachineGroupId.make(viewing.groups.sandboxesBefore),
            }
          : currentStatus;

      const announcement = h.p
        .key("sandbox-status")
        .attr("role", "status")
        .class("sr-only")
        .children(describeSandboxStatus(status));

      if (snapshot === null || AsyncResult.isInitial(h.queries.alerts) || readingSandboxes) {
        return page.children(
          announcement,
          h.div.class("flex justify-end").children(addMachineLink(h)),
          waitingForHub(h, h.queries.fleet, "page", "Hub"),
        );
      }

      const { fleet } = snapshot;

      const active = status !== null && isActive(status) ? status : null;
      const saved = savedView(h.queries.preferences);

      const fahrenheit =
        AsyncResult.isSuccess(h.queries.preferences) && h.queries.preferences.value.fahrenheit;

      const view = viewing?.view ?? saved;

      const awake = status === null ? null : awakeCount(status);

      const offered = offeredMachineColumns(fleet.machines, h.props.owner, status);

      const simple = phone && !(viewing?.details ?? details);

      const columns = shownColumns(machineColumns, view).filter(
        ({ column }) =>
          offered.includes(column) &&
          (!simple || column === "cpu" || column === "memory" || column === "disk"),
      );

      const sandboxColumns = columns.map(({ column }) => column);

      const dialogs =
        dialog !== null &&
        MachineOptions(h, {
          key: "options",
          props: {
            dialog,
            ...(phone && { phoneDetails: details }),
            view: saved,
            groups: fleet.groups,
            members: groupedMachines(fleet),
            columns: machineColumns,
            offered,
            ...(status && { builtIn: describeSandboxGroup(status) }),
          },
          onEmit: {
            Closed: () => Message.ClosedDialog(),
            Previewed: Message.Previewed,
            Applied: Message.ChangedView,
          },
        });

      const changeView = (next: FleetView) => Message.ChangedView({ view: next });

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
              addMachineLink(h),
            ),
          dialogs,
          active !== null &&
            h.div.class("@container space-y-2").children(
              h.div
                .class("flex justify-end gap-2")
                .children(
                  RowHeightButtons(h, view, changeView),
                  viewButton(h, Message.OpenedDialog({ dialog: { _tag: "Display" } })),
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
      const machines = describeFleet(snapshot, currentAlerts(h.queries.alerts));
      const searchable = machines.length > 1 || active !== null;
      const search = route.search.q ?? "";
      const chosen = (searchable && route.search.filters) || [];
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

      const chosenGroup =
        saved.grouped && !view.grouped
          ? undefined
          : choices.find(({ selection }) => selection !== null && selection === route.search.group);

      const selection = chosenGroup?.selection ?? null;

      const changeFilters = (patch: FleetPatch) =>
        Message.Filtered({
          patch,
          focusView: !searchable && !view.grouped && patch.group === undefined,
        });

      const sections = fleetSections(fleet, machines, {
        selection,
        search,
        filters: chosen,
        view,
        costs,
      });

      const count = countPassing(fleet, machines, { selection, search });
      const foundMachines = sections.reduce((sum, { items }) => sum + items.length, 0);
      const narrowed = search.trim() !== "" || chosen.length > 0;

      const onlySandboxes = selection === sandboxGroup.id;

      const foundSandboxes = active === null ? 0 : listSandboxes(active, search).total;

      const shownSandboxes =
        active !== null &&
        (onlySandboxes || (selection === null && chosen.length === 0)) &&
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

      const found = [
        !onlySandboxes && plural(foundMachines, "machine"),
        shownSandboxes !== null &&
          (onlySandboxes || foundSandboxes > 0) &&
          plural(foundSandboxes, "sandbox", "sandboxes"),
      ].filter((text) => text !== false);

      const sectionsBefore = view.grouped
        ? sandboxesIndex(sections, fleet.groups, active?.before ?? null)
        : sections.length;

      return page.children(
        announcement,
        FilterBar(h, {
          toolbar: true,
          key: "filters",
          shown: h.props.shown,
          status: {
            text: found.join(" and "),
            separateCount:
              search.trim() !== "" &&
              (found.length > 1 ||
                (onlySandboxes ? foundSandboxes : foundMachines) !==
                  (chosenGroup?.count ?? machines.length)),
            hint: null,
            note: null,
            searching: false,
          },
          temporaryShortcuts: !view.grouped,
          filters: fleetFilters({
            several: searchable,
            groups: view.grouped || selection !== null ? choices : [],
            selection,
            active: chosen,
            count,
            onChange: changeFilters,
          }),
          onClear: changeFilters(noFilters),
          search: toolbarSearch(h, {
            focused: searchFocused,
            onFocus: Message.SearchFocused({ focused: true }),
            onBlur: Message.SearchFocused({ focused: false }),
            onOpen: Message.RequestedSearch(),
            onClose: Message.ClosedSearch(),
            inputRef: searchRef,
            label: "Search machines",
            value: search,
            onSearch: (text) => Message.Searched({ search: text }),
            onClear: Message.ClearedSearch(),
          }),
          actions: [
            h.button
              .key("stats")
              .attrs({ type: "button", "aria-expanded": view.showStats ? "true" : "false" })
              .class(toolClass(view.showStats) + " max-md:hidden")
              .on("click", changeView({ ...view, showStats: !view.showStats }))
              .children(Icon(h, ChartColumn), "Stats"),
            RowHeightButtons(h, view, changeView),
            viewButton(h, Message.OpenedDialog({ dialog: { _tag: "Display" } })),
            UpdateAllAgents(h, { key: "updates", props: { fleet } }),
            addMachineLink(h, "max-md:sr-only"),
          ],
        }),
        view.showStats &&
          FleetStats(h, {
            machines: sections.flatMap(({ items }) => items.map(({ machine }) => machine)),
            simple,
            animate: statsEntrance === "playing",
          }),
        h.div
          .class("@container " + width.container)
          .onMount(
            followDrag<Message>({
              disabled: !grouped || h.isRunning(SaveMachine) || h.isRunning(ArrangeGroups),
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
                h.div
                  .class("isolate space-y-5 " + width.table)
                  .onMount(keepRowFocus())
                  .children(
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
                              fahrenheit,
                              simple,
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
                          Button(h, {
                            className: "max-md:min-h-11",
                            onPress: Message.ShowedAll(),
                          }).children("Show all machines"),
                        ),
                  ),
            }),
          ),
        dialogs,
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
