import { Effect, Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Layers } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import {
  defaultFleetView,
  FleetView,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { Group } from "../groups/groupCommands.ts";
import { GroupEditor } from "../groups/GroupEditor.ts";
import { ManageGroups } from "../groups/ManageGroups.ts";
import { CurrentPreferences, PreferencesService } from "../preferences/PreferencesService.ts";
import { save, SaveState } from "../settings/SaveState.ts";
import { UpdateAllAgents } from "./AgentUpdate.ts";
import {
  addMachineLink,
  FilterMenu,
  GroupChoices,
  manageGroupsRef,
  ViewMenu,
} from "./fleetToolbar.ts";
import {
  ChosenGroup,
  describeFleet,
  fleetSections,
  groupChoices,
  MachineFilter,
} from "./fleetView.ts";
import { groupedMachines, machineGroupCommands } from "./machineGroupCommands.ts";
import { MachineSection } from "./machineTable.ts";

export const OverviewRoute = AppRoute.subset(["Fleet"]);
export type OverviewRoute = typeof OverviewRoute.Type;

const GroupDialog = Schema.TaggedUnion({
  Manage: {},
  Edit: { group: Schema.NullOr(Group) },
});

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

const searchRef = Html.ref("Machine search", "input");

function narrow(route: OverviewRoute, search: Router.SearchPatch<OverviewRoute>) {
  return Router.patchSearch(AppRoute, route, search).pipe(Command.asNoop);
}

function savedView(preferences: AsyncResult.AsyncResult<Preferences, unknown>) {
  return AsyncResult.isSuccess(preferences) ? preferences.value.fleet : defaultFleetView;
}

class SaveFleetView extends Command.Service<SaveFleetView>()("web/SaveFleetView", {
  args: { view: FleetView },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      PreferencesService,
      (preferences) =>
        ({ view }) =>
          save(preferences.change({ fleet: view })),
    ),
  );
}

export const FleetOverview = Html.component({
  name: "FleetOverview",
  props: Schema.Struct({ route: OverviewRoute, shown: Schema.Boolean }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenMenu),
    folded: Schema.Boolean,
    chosenView: Schema.NullOr(FleetView),
    pending: Schema.Number,
    saved: SaveState,
    dialog: Schema.NullOr(GroupDialog),
  }),
  message: Message,
  restore: false,
  queries: {
    fleet: fleetQuery,
    preferences: { query: CurrentPreferences, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      menu: null,
      folded: false,
      chosenView: null,
      pending: 0,
      saved: SaveState.Idle(),
      dialog: null,
    }),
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
        const { chosenView, pending } = $.model;
        const { grouped } = chosenView ?? savedView($.queries.preferences);

        return $.evolve({ chosenView: view, pending: pending + 1, saved: SaveState.Idle() }).run(
          Command.map(SaveFleetView.make({ view }), (state) => Message.FinishedSave({ state })),
          ...(grouped && !view.grouped ? [narrow($.props.route, { group: undefined })] : []),
        );
      },
      FinishedSave: ($, { state }) => {
        const pending = $.model.pending - 1;

        return $.evolve({
          pending,
          saved: state,
          chosenView: pending > 0 ? $.model.chosenView : null,
        });
      },
      Folded: ($, { folded }) => $.evolve({ folded }),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      ReturnedToToolbar: ($) =>
        $.evolve({ dialog: null }).run(HtmlCommand.focus(manageGroupsRef, () => Component.noop)),
    },
    subscriptions: ({ props }) => [
      props.shown && HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, model) => {
      const fleet = currentFleet(h.queries.fleet);

      const page = h.div.class(
        "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8",
      );

      if (fleet === null) {
        return page.children(
          h.div.class("flex justify-end").children(addMachineLink(h)),
          waitingForHub(h),
        );
      }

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
                .children(
                  "Add a machine to see its repositories and keep an eye on how it's doing.",
                ),
              addMachineLink(h),
            ),
        );
      }

      const view = model.chosenView ?? savedView(h.queries.preferences);

      const machines = describeFleet(fleet);
      const hasGroups = fleet.groups.length > 0;
      const groups = groupChoices(fleet, machines, view);

      const { route } = h.props;
      const named = route.search.group ?? null;
      const chosenGroup = groups.find(({ selection: id }) => id !== null && id === named);
      const selection = chosenGroup?.selection ?? null;
      const choices = view.grouped || selection !== null ? groups : [];
      const grouping = view.grouped || selection !== null || !hasGroups;

      const several = machines.length > 1;
      const search = (several && route.search.q) || "";
      const filters = (several && route.search.filters) || [];
      const { menu, folded, saved, dialog } = model;

      const sections = fleetSections(fleet, machines, {
        selection,
        search,
        filters,
        sort: view.sort,
        grouped: view.grouped,
        hideEmptyGroups: view.hideEmptyGroups,
      });

      const changeView = (next: FleetView) => Message.ChangedView({ view: next });

      const toggleMenu = (name: typeof OpenMenu.Type) => (open: boolean) =>
        Message.ToggledMenu({ menu: name, open });

      const found = sections.reduce((sum, section) => sum + section.machines.length, 0);
      const narrowed = search.trim() !== "" || filters.length > 0;

      return page.children(
        h.div.class("group/toolbar flex flex-wrap items-center gap-2 max-md:gap-1.5").children(
          grouping
            ? h.div
                .key("groups")
                .class(
                  "relative min-w-27 flex-1 " +
                    (selection === null
                      ? "max-md:group-has-[[type=search]:is(:focus,:not(:placeholder-shown))]/toolbar:hidden"
                      : ""),
                )
                .onMount(
                  watchOverflow().pipe(
                    Mount.map((overflows) => Message.Folded({ folded: overflows })),
                  ),
                )
                .children(
                  GroupChoices(h, {
                    choices,
                    hasGroups,
                    selection,
                    folded,
                    onChoose: (chosen) => Message.ChoseGroup({ selection: chosen }),
                    onManage: Message.OpenedDialog({
                      dialog: hasGroups ? { _tag: "Manage" } : { _tag: "Edit", group: null },
                    }),
                  }),
                )
            : h.div.key("ungrouped").class("flex-1 max-md:hidden"),
          several && [
            SearchBox(h, {
              inputRef: searchRef,
              label: "Search machines",
              placeholder: "Search",
              value: search,
              className: "text-base max-md:min-w-20 max-md:flex-1 md:w-40 md:text-sm xl:w-56",
              onSearch: (text) => Message.Searched({ search: text }),
              onClear: Message.ClearedSearch(),
            }),
            FilterMenu(h, {
              machines,
              filters,
              open: menu === "filter",
              onOpenChange: toggleMenu("filter"),
              onChange: (next) => Message.Filtered({ filters: next }),
            }),
          ],
          ViewMenu(h, {
            view,
            changed: !Equal.equals(view, defaultFleetView),
            hasGroups,
            open: menu === "view",
            onOpenChange: toggleMenu("view"),
            onChange: changeView,
            onReset: changeView(defaultFleetView),
          }),
          addMachineLink(h, "max-md:sr-only"),
        ),
        h.p
          .attr("role", "status")
          .class("sr-only")
          .children(narrowed && `${plural(found, "machine")} found`),
        saved._tag === "Failed" &&
          h.p.attr("role", "alert").class("text-sm text-danger").children(saved.message),
        h.div.class("@container space-y-5").children(
          sections.map((section) =>
            MachineSection(h, {
              section,
              title:
                section.group?.name ??
                chosenGroup?.label ??
                (view.grouped && choices.length > 0 ? "Other machines" : "Machines"),
              hubVersion: fleet.hubVersion,
              view,
              onSort: (sort) => changeView({ ...view, sort }),
              onChooseMachines: (group) =>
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
        h.div
          .class("flex flex-wrap justify-end gap-2 empty:hidden")
          .children(UpdateAllAgents(h, { key: "updates", props: { fleet } })),
        dialog?._tag === "Manage" &&
          ManageGroups(h, {
            key: "manage",
            props: { kind: "machine", groups: fleet.groups, members: groupedMachines(fleet) },
            onEmit: { Closed: () => Message.ReturnedToToolbar() },
          }),
        dialog?._tag === "Edit" &&
          GroupEditor(h, {
            key: dialog.group?.id ?? "new",
            props: {
              kind: "machine",
              group: dialog.group,
              groups: fleet.groups,
              members: groupedMachines(fleet),
            },
            onEmit: {
              Closed: () => Message.ClosedDialog(),
              Deleted: () => Message.ReturnedToToolbar(),
            },
          }),
      );
    },
  })
  .pipe(Component.provide([SaveFleetView.layer, machineGroupCommands]));
