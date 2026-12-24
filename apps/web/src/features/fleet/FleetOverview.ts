import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Layers, Plus } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import {
  defaultFleetView,
  FleetView,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { GroupDialog, GroupDialogs, managingGroups } from "../groups/GroupDialogs.ts";
import { overviewFilterMenu, overviewViewMenu } from "../overview/overviewMenus.ts";
import { ChosenGroup, groupChoices } from "../overview/overviewSections.ts";
import { OverviewTable } from "../overview/OverviewTable.ts";
import { addButtonClass, manageGroupsRef, OverviewToolbar } from "../overview/OverviewToolbar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage, usesCosts } from "../usage/recentCosts.ts";
import { UpdateAllAgents } from "./AgentUpdate.ts";
import { CloudSandboxes } from "./CloudSandboxes.ts";
import { countPassing, describeFleet, fleetSections, MachineFilter } from "./fleetView.ts";
import { groupedMachines, machineGroupCommands } from "./machineGroupCommands.ts";
import { hasColumn, machineColumns, machineRow } from "./machineTable.ts";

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
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Machine search", "input");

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
    saved: SaveState,
    dialog: Schema.NullOr(GroupDialog),
  }),
  message: Message,
  queries: {
    fleet: fleetQuery,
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
    init: () => ({ menu: null, folded: false, saved: SaveState.Idle(), dialog: null }),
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

        return $.evolve({ saved: SaveState.Idle() }).run(
          Command.map(SavePreference.make({ patch: { fleet: view } }), (state) =>
            Message.FinishedSave({ state }),
          ),
          ...(grouped && !view.grouped ? [narrow($.props.route, { group: undefined })] : []),
        );
      },
      FinishedSave: ($, { state }) => $.evolve({ saved: state }),
      Folded: ($, { folded }) => $.evolve({ folded }),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      ReturnedToToolbar: ($) =>
        $.evolve({ dialog: null }).run(HtmlCommand.focus(manageGroupsRef, () => Component.noop)),
    },
    subscriptions: ({ props }) => [
      props.shown && HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { menu, folded, saved, dialog }) => {
      const fleet = currentFleet(h.queries.fleet);

      const page = h.div.class(
        "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8",
      );

      if (fleet === null) {
        return page.children(
          h.div.class("flex justify-end").children(addMachineLink(h)),
          waitingForHub(h, h.queries.fleet, "page"),
        );
      }

      const sandboxes =
        h.props.owner !== null && CloudSandboxes(h, { key: "sandboxes", props: {} });

      if (fleet.machines.length === 0) {
        return page.children(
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
          sandboxes,
        );
      }

      const { route } = h.props;
      const view = savedView(h.queries.preferences);
      const machines = describeFleet(fleet);
      const several = machines.length > 1;
      const search = (several && route.search.q) || "";
      const filters = (several && route.search.filters) || [];
      const costs = recentCosts(h.queries.usage);

      const offeredColumns = machineColumns.filter(
        (column) =>
          (column.column !== "cost" || h.props.owner !== null) &&
          fleet.machines.some((machine) => hasColumn(machine, column)),
      );

      const columns = offeredColumns.filter(({ column }) => !view.hiddenColumns.includes(column));

      const width = measuredWidth(columns.length);

      const choices = groupChoices(fleet.groups, machines, {
        hideEmptyGroups: view.hideEmptyGroups,
        others: "Other machines",
      });

      const chosenGroup = choices.find(
        ({ selection }) => selection !== null && selection === route.search.group,
      );

      const selection = chosenGroup?.selection ?? null;
      const sections = fleetSections(fleet, machines, { selection, search, filters, view, costs });
      const count = countPassing(fleet, machines, { selection, search });
      const found = sections.reduce((sum, { items }) => sum + items.length, 0);
      const narrowed = search.trim() !== "" || filters.length > 0;
      const changeView = (next: FleetView) => Message.ChangedView({ view: next });

      const toggleMenu = (name: typeof OpenMenu.Type) => (open: boolean) =>
        Message.ToggledMenu({ menu: name, open });

      return page.children(
        OverviewToolbar(h, {
          groups: {
            choices,
            saved: fleet.groups.length > 0,
            shown: view.grouped,
            selection,
            folded,
            onFold: (value) => Message.Folded({ folded: value }),
            onChoose: (chosen) => Message.ChoseGroup({ selection: chosen }),
            onManage: Message.OpenedDialog({
              dialog: managingGroups({ hasGroups: fleet.groups.length > 0 }),
            }),
          },
          lead: UpdateAllAgents(h, { key: "updates", props: { fleet } }),
          find: several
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
            hasGroups: fleet.groups.length > 0,
            defaultView: defaultFleetView,
            columns: offeredColumns,
            open: menu === "view",
            onOpenChange: toggleMenu("view"),
            onChange: changeView,
          }),
          add: addMachineLink(h, "max-md:sr-only"),
        }),
        h.p
          .attr("role", "status")
          .class("sr-only")
          .children(narrowed && `${plural(found, "machine")} found`),
        saved._tag === "Failed" &&
          h.p.attr("role", "alert").class("text-sm text-danger").children(saved.message),
        h.div.class("@container " + width.container).children(
          h.div.class("space-y-5 " + width.table).children(
            sections.map((section) =>
              OverviewTable(h, {
                kind: "machine",
                section,
                title:
                  section.group?.name ??
                  chosenGroup?.label ??
                  (view.grouped && choices.length > 0 ? "Other machines" : "Machines"),
                columns,
                hasColumn: ({ machine }, column) => hasColumn(machine, column),
                sort: view.sort,
                defaultSort: defaultFleetView.sort,
                row: (machine) =>
                  machineRow(h, machine, {
                    hubVersion: fleet.hubVersion,
                    compact: view.compact,
                    live: h.props.shown,
                    columns,
                    costs,
                  }),
                onSort: (sort) => changeView({ ...view, sort }),
                onChooseMembers: (group) =>
                  Message.OpenedDialog({ dialog: { _tag: "Edit", group } }),
              }),
            ),
            sections.length === 0 &&
              h.div
                .class(
                  "flex flex-col items-center gap-3 rounded-xl border border-line bg-surface px-4 py-12 text-sm text-ink-muted",
                )
                .children(
                  "No machines match.",
                  Button(h, { onPress: Message.ShowedAll() }).children("Show all machines"),
                ),
          ),
        ),
        sandboxes,
        GroupDialogs(h, {
          dialog,
          kind: "machine",
          groups: fleet.groups,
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

      machineGroupCommands,
    ]),
  );
