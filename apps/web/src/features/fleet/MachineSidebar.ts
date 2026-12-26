import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, currentSnapshot, fleetQuery } from "#/rpc/fleetQuery.ts";
import { HubRequestError, writeProblem } from "#/rpc/Hub.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  OpenContextMenu,
  type MenuArea,
} from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { notice } from "#/ui/notice.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";

import { GroupDialog, GroupDialogs } from "../groups/GroupDialogs.ts";
import {
  afterDrag,
  DragEvent,
  draggedClass,
  draggedItem,
  dropGroup,
  followDrag,
  GroupDrag,
} from "../groups/groupDrag.ts";
import { ungrouped } from "../overview/overviewSections.ts";
import { OverviewSidebar, SidebarGroup, withoutGroup } from "../overview/OverviewSidebar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { AnsweredSandboxes, connectedSandboxes } from "../settings/sandboxes/liveSandboxes.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage } from "../usage/recentCosts.ts";
import { describeFleet, fleetSections } from "./fleetView.ts";
import { groupedMachines, machineGroupCommands } from "./machineGroupCommands.ts";
import { machineIdentity } from "./machineIdentity.ts";
import { machineGroupMenu, machineMenu } from "./machineMenu.ts";
import { MachineRequest } from "./machineRequests.ts";
import { shownTab } from "./machineTabs.ts";
import { describeSandboxGroup } from "./sandboxGroup.ts";
import { SaveMachine } from "./SaveMachine.ts";

import type { FleetMachine, FleetSection } from "./fleetView.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  ToggledGroup: { id: Schema.String },
  ToggledList: {},
  ChoseMachine: {},
  OpenedMachine: {},
  ChangedMenu: { change: ContextMenuChange },
  Dragged: { event: DragEvent },
  Moved: { machineId: Schema.String, groupId: Schema.NullOr(Schema.String) },
  FailedMove: { machine: Machine, error: HubRequestError },
  Requested: { request: MachineRequest },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
});
type Message = typeof Message.Type;

const MachineRoute = AppRoute.subset(["Machine"]);
type MachineRoute = typeof MachineRoute.Type;

const machineMove = notice("machine-move");

const searchRef = Html.ref("Sidebar search", "input");
const machineLinkRef = Html.ref("Sidebar machine", "a");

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
  const diskNearlyFull = described.nearlyFullDisks.length > 0;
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
    folded: Schema.Array(Schema.String),
    listed: Schema.Boolean,
    menu: Schema.NullOr(OpenContextMenu),
    drag: Schema.NullOr(GroupDrag),
    dialog: Schema.NullOr(GroupDialog),
  }),
  message: Message,
  events: MachineRequest,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: fleetQuery,
    preferences: { query: CurrentPreferences, args: () => ({}) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner }, queries: { preferences } }) =>
        owner !== null &&
        AsyncResult.isSuccess(preferences) &&
        preferences.value.fleet.sort?.by === "cost"
          ? recentUsage(owner, "machine")
          : undefined,
    },
    sandboxes: {
      query: AnsweredSandboxes,
      args: ({ props: { owner }, model: { dialog } }) =>
        owner !== null && dialog?._tag === "Manage" ? {} : undefined,
    },
  },
})
  .make({
    init: () => ({
      search: "",
      folded: [],
      listed: false,
      menu: null,
      drag: null,
      dialog: null,
    }),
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
      ToggledGroup: ($, { id }) =>
        $.evolve({
          folded: (folded) =>
            folded.includes(id) ? folded.filter((item) => item !== id) : [...folded, id],
        }),
      ToggledList: ($) => $.evolve({ listed: !$.model.listed }),
      ChoseMachine: ($) => $.evolve({ listed: false }),
      OpenedMachine: ($) => {
        const opened = currentFleet($.queries.fleet)?.machines.find(
          ({ id }) => id === $.props.open?.params.machineId,
        );

        return $.evolve({
          folded: withoutGroup(opened?.groupId ?? null),
        });
      },
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      Dragged: ($, { event }) => $.evolve({ drag: afterDrag(event) }),
      Moved: ($, { machineId, groupId }) => {
        const machine = currentFleet($.queries.fleet)?.machines.find(({ id }) => id === machineId);

        if (!machine || machine.groupId === groupId) {
          return $.evolve({ drag: null });
        }

        const change = {
          _tag: "Group" as const,
          groupId: groupId === null ? null : MachineGroupId.make(groupId),
        };

        return $.evolve({ drag: null, folded: withoutGroup(groupId) })
          .send(ToastProvider, machineMove.cleared)
          .run(
            SaveMachine.make({ machineId: machine.id, change }).pipe(
              Command.match({
                onSuccess: () => Component.noop,
                onFailure: (error) => Message.FailedMove({ machine, error }),
              }),
            ),
            HtmlCommand.focus(machineLinkRef.at(machine.id), () => Component.noop),
          );
      },
      FailedMove: ($, { machine, error }) =>
        $.send(
          ToastProvider,
          machineMove.unfinished(`move ${machineLabel(machine)}`, writeProblem(error)),
        ),
      Requested: ($, { request }) => $.emit(request),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
    },
    subscriptions: () => [
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { search, folded, listed, menu, drag, dialog }) => {
      const { open } = h.props;
      const { preferences } = h.queries;
      const snapshot = currentSnapshot(h.queries.fleet);
      const fleet = snapshot?.fleet ?? null;
      const view = AsyncResult.isSuccess(preferences) ? preferences.value.fleet : defaultFleetView;
      const searching = search.trim() !== "";

      const sections =
        snapshot === null
          ? []
          : fleetSections(snapshot.fleet, describeFleet(snapshot), {
              selection: null,
              search,
              filters: [],
              view: { ...view, hideEmptyGroups: true },
              costs: recentCosts(h.queries.usage),
            });

      const groups = fleet?.groups ?? [];
      const grouped = view.grouped && groups.length > 0;

      const emptyTargets =
        drag === null
          ? []
          : [...groups, null].flatMap((group) =>
              sections.some((section) => section.group === group) ? [] : [{ group, items: [] }],
            );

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

        const section = ({ group, items }: FleetSection) => {
          const id = group?.id ?? ungrouped;

          const [heading, listedRows] = SidebarGroup(h, {
            kind: "machine",
            group,
            count: items.length,
            folded: folded.includes(id),
            searching,
            foldedNote:
              items.some(({ nearlyFullDisks }) => nearlyFullDisks.length > 0) &&
              h.span
                .class("text-danger")
                .children(
                  Icon(h, TriangleAlert, "size-3.75"),
                  h.span.class("sr-only").children("Has a disk that is nearly full"),
                ),
            rows: rows(items),
            onToggle: Message.ToggledGroup({ id }),
          });

          return h.div
            .key(id)
            .attrs({ ...dropGroup(id, drag), "data-color": group?.color ?? "none" })
            .class(group ? sidebarList.group : sidebarList.ungrouped)
            .children(group === null ? heading : area(id).children(heading), listedRows);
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
            ? [...sections, ...emptyTargets].map(section)
            : sections.map(({ items }) =>
                h.ul
                  .key("all")
                  .class(sidebarList.ungrouped + " " + sidebarList.rows)
                  .children(rows(items)),
              ),
        });
      };

      const sandboxes = connectedSandboxes(h.queries.sandboxes);

      return h.div
        .onMount(
          followDrag<Message>({
            disabled: !grouped,
            onDrag: (event) => Message.Dragged({ event }),
            onMove: (machineId, groupId) => Message.Moved({ machineId, groupId }),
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
          fleet !== null &&
            GroupDialogs(h, {
              dialog,
              kind: "machine",
              groups,
              builtIn: sandboxes === null ? undefined : describeSandboxGroup(sandboxes),
              members: groupedMachines(fleet),
              finished: Message.ClosedDialog(),
              closedEditor: Message.ClosedDialog(),
            }),
        );
    },
  })
  .pipe(
    Component.provide([
      ReadUsage.layer,
      AnsweredSandboxes.layer,
      SaveMachine.layer,
      machineGroupCommands,
    ]),
  );
