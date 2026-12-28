import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, currentSnapshot, fleetQuery } from "#/rpc/fleetQuery.ts";
import { HubRequestError } from "#/rpc/Hub.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  OpenContextMenu,
  type MenuArea,
} from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { defaultFleetView, FleetView } from "@fleetfrog/protocol/domain/preferences";

import { alertsQuery, currentAlerts } from "../alerts/liveAlerts.ts";
import { arrangeGroups, orderNotice } from "../groups/arrangeGroups.ts";
import { ArrangeGroups } from "../groups/groupCommands.ts";
import { GroupDialog } from "../groups/groupDraft.ts";
import {
  afterDrag,
  DragEvent,
  draggedClass,
  draggedItem,
  followDrag,
  GroupDrag,
  withDropTargets,
} from "../groups/groupDrag.ts";
import { groupPreview, MachineOptions } from "../groups/GroupOptions.ts";
import { ungrouped } from "../overview/overviewSections.ts";
import { OverviewSidebar, SidebarGroup, revealGroup } from "../overview/OverviewSidebar.ts";
import { FoldChange, FoldedGroups, ReadFolds, SaveFold } from "../overview/sidebarFolds.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { AnsweredSandboxes, connectedSandboxes } from "../settings/sandboxes/liveSandboxes.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage } from "../usage/recentCosts.ts";
import { describeFleet, fleetSections } from "./fleetView.ts";
import { groupedMachines, machineGroupCommands, previewFleet } from "./machineGroupCommands.ts";
import { machineIdentity } from "./machineIdentity.ts";
import { machineGroupMenu, machineMenu } from "./machineMenu.ts";
import { MachineRequest } from "./machineRequests.ts";
import { machineColumns, offeredMachineColumns } from "./machineTable.ts";
import { shownTab } from "./machineTabs.ts";
import { machineMove, moveMachine, unfinishedMove } from "./moveMachine.ts";
import { describeSandboxGroup } from "./sandboxGroup.ts";
import { SaveMachine } from "./SaveMachine.ts";

import type { FleetMachine, FleetSection } from "./fleetView.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  ReadFolds: { groups: FoldedGroups },
  ToggledGroup: FoldChange,
  ToggledList: {},
  ChoseMachine: {},
  OpenedMachine: {},
  ChangedMenu: { change: ContextMenuChange },
  Dragged: { event: DragEvent },
  Arranged: { groupId: Schema.String, target: Schema.String },
  FinishedArranging: { state: SaveState },
  Moved: { machineId: Schema.String, groupId: Schema.NullOr(Schema.String) },
  FailedMove: { machine: Machine, error: HubRequestError },
  Requested: { request: MachineRequest },
  Previewed: { preview: groupPreview(FleetView) },
  ChangedView: { view: FleetView },
  SavedView: { state: SaveState },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
});
type Message = typeof Message.Type;

const MachineRoute = AppRoute.subset(["Machine"]);
type MachineRoute = typeof MachineRoute.Type;

const searchRef = Html.ref("Sidebar search", "input");
const machineLinkRef = Html.ref("Sidebar machine", "a");

const focusMachine = (id: string) =>
  HtmlCommand.focus(machineLinkRef.at(id), ({ found }) =>
    found ? Component.noop : Message.RequestedSearch(),
  );

const hasNearlyFullDisk = ({ alerts }: FleetMachine) =>
  alerts.some(({ condition }) => condition === "disk-nearly-full");

function machineHref(machine: Machine, open: MachineRoute | null) {
  const { tab: openTab, ...charted } = open?.search ?? {};
  const tab = shownTab(machine, openTab);

  return AppRoute.Machine.href({
    params: { machineId: machine.id },
    search: tab === undefined ? charted : { ...charted, tab },
  });
}

function machineLink(
  h: Html.H<Message>,
  area: MenuArea<Message>,
  described: FleetMachine,
  {
    open,
    compact,
    dragged,
  }: {
    readonly open: MachineRoute | null;
    readonly compact: boolean;
    readonly dragged: boolean;
  },
) {
  const { machine, name } = described;
  const diskNearlyFull = hasNearlyFullDisk(described);
  const current = open?.params.machineId === machine.id;

  return h.li.key(machine.id).children(
    area(machine.id).children(
      h.a
        .ref(machineLinkRef.at(machine.id))
        .attrs({
          ...draggedItem(machine.id),
          href: machineHref(machine, open),
          "aria-current": current ? "page" : undefined,
          "aria-label": name,
          draggable: "false",
          "aria-describedby":
            `machine-note-${machine.id}` + (diskNearlyFull ? ` sidebar-${machine.id}` : ""),
        })
        .on("click", Message.ChoseMachine())
        .class(
          `group flex items-center gap-2.5 ${compact ? "min-h-10 py-1" : "min-h-14 py-1.5"} ` +
            sidebarList.row(current),
          dragged && draggedClass,
        )
        .children(
          machineIdentity(h, described, { compact, marksStatus: true }),
          diskNearlyFull &&
            h.span
              .attr("id", "sidebar-" + machine.id)
              .class("ms-auto shrink-0")
              .children(
                h.span.class("sr-only").children("Disk nearly full"),
                Icon(h, TriangleAlert, "size-3.75 text-danger"),
              ),
        ),
    ),
  );
}

export const MachineSidebar = Html.component({
  name: "MachineSidebar",
  props: Schema.Struct({
    open: Schema.NullOr(MachineRoute),
    owner: Schema.NullOr(Schema.String),
    overviewUrl: Schema.String,
  }),
  model: Schema.Struct({
    search: Schema.String,
    savedFolds: FoldedGroups,
    folded: Schema.Record(Schema.String, Schema.Boolean),
    listed: Schema.Boolean,
    menu: Schema.NullOr(OpenContextMenu),
    drag: Schema.NullOr(GroupDrag),
    viewing: groupPreview(FleetView),
    dialog: Schema.NullOr(GroupDialog),
  }),
  message: Message,
  events: MachineRequest,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: fleetQuery,
    alerts: alertsQuery,
    preferences: { query: CurrentPreferences, args: () => ({}) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner }, queries: { preferences }, model: { viewing } }) =>
        owner !== null &&
        AsyncResult.isSuccess(preferences) &&
        (viewing?.view ?? preferences.value.fleet).sort?.by === "cost"
          ? recentUsage(owner, "machine")
          : undefined,
    },
    sandboxes: {
      query: AnsweredSandboxes,
      args: ({ props: { owner }, model: { dialog } }) =>
        owner !== null && dialog !== null ? {} : undefined,
    },
  },
})
  .make({
    init: ($) =>
      $.set({
        search: "",
        folded: {},
        savedFolds: [],
        listed: false,
        menu: null,
        drag: null,
        dialog: null,
        viewing: null,
      }).run(
        Command.map(ReadFolds.make({ owner: $.props.owner, kind: "machine" }), (groups) =>
          Message.ReadFolds({ groups }),
        ),
      ),
    onPropsChange: ({ open }, previous) =>
      open?.params.machineId === previous.open?.params.machineId
        ? undefined
        : Message.OpenedMachine(),
    update: {
      Searched: ($, { search }) => $.evolve({ search, listed: true }),
      RequestedSearch: ($) =>
        $.run(HtmlCommand.focus(searchRef, () => Component.noop)).run(
          HtmlCommand.select(searchRef, () => Component.noop),
        ),
      ClearedSearch: ($) =>
        $.evolve({ search: "" }).run(HtmlCommand.focus(searchRef, () => Component.noop)),
      ReadFolds: ($, { groups }) => $.evolve({ savedFolds: groups }),
      ToggledGroup: ($, { id, folded }) =>
        $.evolve({ folded: (groups) => ({ ...groups, [id]: folded }) }).run(
          SaveFold.make({ owner: $.props.owner, kind: "machine", id, folded }).pipe(Command.asNoop),
        ),
      ToggledList: ($) => $.evolve({ listed: !$.model.listed }),
      ChoseMachine: ($) => $.evolve({ listed: false }),
      OpenedMachine: ($) => {
        const opened = currentFleet($.queries.fleet)?.machines.find(
          ({ id }) => id === $.props.open?.params.machineId,
        );

        return $.evolve({
          folded: revealGroup(opened?.groupId ?? null),
        });
      },
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      Dragged: ($, { event }) => $.evolve({ drag: afterDrag(event) }),
      Arranged: ($, move) =>
        $.evolve({ drag: null }).run(
          ...arrangeGroups(
            currentFleet($.queries.fleet)?.groups ?? [],
            move,
            Message.FinishedArranging,
          ),
        ),
      FinishedArranging: ($, { state }) => $.send(ToastProvider, orderNotice(state)),
      Moved: ($, { machineId, groupId }) => {
        const machine = currentFleet($.queries.fleet)?.machines.find(({ id }) => id === machineId);

        if (!machine || machine.groupId === groupId) {
          return $.evolve({ drag: null });
        }

        return $.evolve({ drag: null, folded: revealGroup(groupId) })
          .send(ToastProvider, machineMove.cleared)
          .run(
            moveMachine(machine, groupId, (error) => Message.FailedMove({ machine, error })),
            focusMachine(machine.id),
          );
      },
      FailedMove: ($, { machine, error }) =>
        $.send(ToastProvider, unfinishedMove(machine, error)).run(focusMachine(machine.id)),
      Requested: ($, { request }) => $.emit(request),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      Previewed: ($, { preview }) => $.evolve({ viewing: preview }),
      ChangedView: ($, { view }) =>
        $.evolve({ viewing: null, dialog: null }).run(
          Command.map(saveView($.queries.preferences, "fleet", view), (state) =>
            Message.SavedView({ state }),
          ),
        ),
      SavedView: ($, { state }) => $.send(ToastProvider, viewSaveNotice("fleet", state)),
      ClosedDialog: ($) => $.evolve({ dialog: null, viewing: null }),
    },
    subscriptions: () => [
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { savedFolds, search, folded, listed, menu, drag, dialog, viewing }) => {
      const { open } = h.props;
      const { preferences } = h.queries;
      const source = currentSnapshot(h.queries.fleet);
      const snapshot = source && { ...source, fleet: previewFleet(source.fleet, viewing?.groups) };
      const fleet = snapshot?.fleet ?? null;
      const saved = AsyncResult.isSuccess(preferences) ? preferences.value.fleet : defaultFleetView;
      const view = viewing?.view ?? saved;
      const searching = search.trim() !== "";

      const sections =
        snapshot === null
          ? []
          : fleetSections(
              snapshot.fleet,
              describeFleet(snapshot, currentAlerts(h.queries.alerts)),
              {
                selection: null,
                search,
                filters: [],
                view: { ...view, hideEmptyGroups: true },
                costs: recentCosts(h.queries.usage),
              },
            );

      const groups = fleet?.groups ?? [];
      const grouped = view.grouped && groups.length > 0;

      const openedMachine = fleet?.machines.find(({ id }) => id === menu?.target);
      const openedGroup = groups.find(({ id }) => id === menu?.target);

      const menuSections = openedMachine
        ? machineMenu(h, openedMachine, {
            href: machineHref(openedMachine, open),
            groups,
            send: (request) => Message.Requested({ request }),
            onMove: (groupId) => Message.Moved({ machineId: openedMachine.id, groupId }),
          })
        : openedGroup
          ? machineGroupMenu(h, {
              onEdit: Message.OpenedDialog({ dialog: { _tag: "Edit", group: openedGroup } }),
              onManage: Message.OpenedDialog({ dialog: { _tag: "Manage" } }),
            })
          : [];

      const list = (area: MenuArea<Message>) => {
        const rows = (machines: FleetSection["items"]) =>
          machines.map((described) =>
            machineLink(h, area, described, {
              open,
              compact: view.compact,
              dragged: drag?.id === described.machine.id,
            }),
          );

        const section = ({ group, items, onlyTakesDrops }: FleetSection) => {
          const id = group?.id ?? ungrouped;

          const closed =
            folded[id] ??
            (savedFolds.includes(id) &&
              !items.some(({ machine }) => machine.id === open?.params.machineId));

          return SidebarGroup(h, {
            kind: "machine",
            group,
            count: onlyTakesDrops ? null : items.length,
            folded: closed,
            searching,
            drag,
            area,
            foldedNote:
              items.some(hasNearlyFullDisk) &&
              h.span
                .class("text-danger")
                .children(
                  Icon(h, TriangleAlert, "size-3.75"),
                  h.span.class("sr-only").children("Has a disk that is nearly full"),
                ),
            rows: rows(items),
            onToggle: Message.ToggledGroup({ id, folded: !closed }),
          });
        };

        return OverviewSidebar(h, {
          kind: "machine",
          overviewUrl: h.props.overviewUrl,
          current: open?.params.machineId ?? null,
          loaded: fleet !== null,
          listed,
          search,
          searchRef,
          onSearch: (text) => Message.Searched({ search: text }),
          onClearSearch: Message.ClearedSearch(),
          onToggleList: Message.ToggledList(),
          sections: grouped
            ? withDropTargets(sections, groups, drag).map(section)
            : sections.map(({ items }) =>
                h.ul
                  .key("all")
                  .class(sidebarList.ungrouped + " " + sidebarList.rows)
                  .children(rows(items)),
              ),
        });
      };

      const sandboxes = connectedSandboxes(h.queries.sandboxes);

      return h.div.children(
        h.div
          .onMount(
            followDrag<Message>({
              disabled: !grouped || h.isRunning(SaveMachine) || h.isRunning(ArrangeGroups),
              holdsPage: true,
              onDrag: (event) => Message.Dragged({ event }),
              onMove: (machineId, groupId) => Message.Moved({ machineId, groupId }),
              onArrange: (groupId, target) => Message.Arranged({ groupId, target }),
            }),
          )
          .children(
            ContextMenu(h, {
              key: "machines",
              label:
                "Actions for " +
                (openedGroup?.name ?? (openedMachine ? machineLabel(openedMachine) : "machine")),
              open: menu,
              sections: menuSections,
              onChange: (change) => Message.ChangedMenu({ change }),
              view: list,
            }),
          ),
        fleet !== null &&
          dialog !== null &&
          MachineOptions(h, {
            key: "options",
            props: {
              dialog,
              view: saved,
              groups: fleet.groups,
              members: groupedMachines(fleet),
              columns: machineColumns,
              offered: offeredMachineColumns(fleet.machines, h.props.owner, sandboxes),
              ...(sandboxes && { builtIn: describeSandboxGroup(sandboxes) }),
            },
            onEmit: {
              Closed: () => Message.ClosedDialog(),
              Previewed: Message.Previewed,
              Applied: Message.ChangedView,
            },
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
