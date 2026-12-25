import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Icon } from "#/ui/Icon.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";

import { ungrouped } from "../overview/overviewSections.ts";
import { OverviewSidebar, SidebarGroup } from "../overview/OverviewSidebar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage } from "../usage/recentCosts.ts";
import { describeFleet, fleetSections } from "./fleetView.ts";
import { machineIdentity } from "./machineIdentity.ts";
import { shownTab } from "./machineTabs.ts";

import type { FleetMachine, FleetSection } from "./fleetView.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  ToggledGroup: { id: Schema.String },
  ToggledList: {},
  ChoseMachine: {},
  OpenedMachine: {},
});
type Message = typeof Message.Type;

const MachineRoute = AppRoute.subset(["Machine"]);
type MachineRoute = typeof MachineRoute.Type;

const searchRef = Html.ref("Sidebar search", "input");

function machineLink(
  h: Html.H<Message>,
  described: FleetMachine,
  {
    open,
    hubVersion,
    compact,
  }: {
    readonly open: MachineRoute | null;
    readonly hubVersion: string;
    readonly compact: boolean;
  },
) {
  const { machine, name, online } = described;
  const diskNearlyFull = described.nearlyFullDisks.length > 0;
  const current = open?.params.machineId === machine.id;
  const { tab: openTab, ...charted } = open?.search ?? {};
  const tab = shownTab(machine, openTab);

  return h.li.key(machine.id).children(
    h.a
      .attrs({
        href: AppRoute.Machine.href({
          params: { machineId: machine.id },
          search: tab === undefined ? charted : { ...charted, tab },
        }),
        "aria-current": current ? "page" : undefined,
        "aria-label": name,
        "aria-describedby": `machine-note-${machine.id} sidebar-${machine.id}`,
      })
      .on("click", Message.ChoseMachine())
      .class(
        `group flex items-center gap-2.5 ${compact ? "min-h-10 py-1" : "min-h-14 py-1.5"} ` +
          sidebarList.row(current),
      )
      .children(
        machineIdentity(h, described, { hubVersion, compact }),
        h.span
          .attr("id", "sidebar-" + machine.id)
          .class("ms-auto shrink-0")
          .children(
            h.span
              .class(online ? "sr-only" : "text-xs text-ink-muted")
              .children(online ? "Online" : "Offline"),
            diskNearlyFull
              ? [
                  h.span.class("sr-only").children(", disk nearly full"),
                  Icon(h, TriangleAlert, "size-3.75 text-danger"),
                ]
              : online &&
                  h.span.attr("aria-hidden", "true").class("block size-2 rounded-full bg-clean"),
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
  }),
  message: Message,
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
  },
})
  .make({
    init: () => ({ search: "", folded: [], listed: false }),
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
          folded: (folded) => folded.filter((id) => id !== (opened?.groupId ?? ungrouped)),
        });
      },
    },
    subscriptions: () => [
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { search, folded, listed }) => {
      const { open } = h.props;
      const { preferences } = h.queries;
      const fleet = currentFleet(h.queries.fleet);
      const view = AsyncResult.isSuccess(preferences) ? preferences.value.fleet : defaultFleetView;
      const searching = search.trim() !== "";

      const sections =
        fleet === null
          ? []
          : fleetSections(fleet, describeFleet(fleet), {
              selection: null,
              search,
              filters: [],
              view: { ...view, hideEmptyGroups: true },
              costs: recentCosts(h.queries.usage),
            });

      const rows = (machines: FleetSection["items"]) =>
        machines.map((described) =>
          machineLink(h, described, {
            open,
            hubVersion: fleet?.hubVersion ?? "",
            compact: view.compact,
          }),
        );

      const grouped = view.grouped && (fleet?.groups.length ?? 0) > 0;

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
        sections: sections.map(({ group, items }) => {
          if (!grouped) {
            return h.ul
              .key("all")
              .class(sidebarList.ungrouped + " " + sidebarList.rows)
              .children(rows(items));
          }

          const id = group?.id ?? ungrouped;

          return h.div
            .key(id)
            .class(group ? sidebarList.group : sidebarList.ungrouped)
            .attr("data-color", group?.color ?? "none")
            .children(
              SidebarGroup(h, {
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
              }),
            );
        }),
      });
    },
  })
  .pipe(Component.provide(ReadUsage.layer));
