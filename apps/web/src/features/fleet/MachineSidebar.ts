import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { sharedElement } from "#/ui/sharedElement.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";

import { ungrouped } from "../overview/overviewSections.ts";
import { OverviewSidebar, SidebarGroup } from "../overview/OverviewSidebar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage } from "../usage/recentCosts.ts";
import { describeFleet, fleetSections, isNearlyFull } from "./fleetView.ts";
import { shownTab } from "./machineTabs.ts";
import { LiveSidebarReading, SidebarReading } from "./SidebarReading.ts";
import { percent } from "./systemFormat.ts";

import type { FleetMachine, FleetSection } from "./fleetView.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  ToggledGroup: { id: Schema.String },
  ToggledList: {},
  ChoseMachine: {},
  ChangedWidth: { wide: Schema.Boolean },
  OpenedMachine: {},
});
type Message = typeof Message.Type;

const MachineRoute = AppRoute.subset(["Machine"]);
type MachineRoute = typeof MachineRoute.Type;

const showsListBeside = "(min-width: 48rem)";

const searchRef = Html.ref("Sidebar search", "input");

function gauges(
  h: Html.H<Message>,
  { machine, disk, diskName }: FleetMachine,
  { live }: { live: boolean },
) {
  const spokenDisk = disk === null ? "–" : percent.format(disk);

  return h.span.class("mt-2 grid grid-cols-3 gap-3").children(
    (["cpu", "memory"] as const).map((reading) =>
      LiveSidebarReading(h, { key: `${reading}-${machine.id}`, props: { machine, reading, live } }),
    ),
    SidebarReading(h, {
      reading: "disk",
      share: disk,
      spoken: diskName === null ? spokenDisk : `${spokenDisk} on ${diskName}`,
      problem: isNearlyFull(disk),
      title: diskName ?? undefined,
    }),
  );
}

function machineLink(
  h: Html.H<Message>,
  described: FleetMachine,
  { open, live }: { readonly open: MachineRoute | null; readonly live: boolean },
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
        "aria-describedby": "sidebar-" + machine.id,
      })
      .on("click", Message.ChoseMachine())
      .class("block py-2.5 " + sidebarList.row(current))
      .children(
        h.span.class("flex items-center gap-2.5").children(
          h.span
            .class("shared-element")
            .onMount(sharedElement({ name: "machine-art-" + machine.id }))
            .children(
              MachineArt(h, {
                key: machine.id,
                machine,
                className: "w-8.5 " + (online ? "" : "grayscale"),
              }),
            ),
          h.span
            .class(
              "shared-element min-w-0 truncate font-semibold " + (online ? "" : "text-ink-muted"),
            )
            .onMount(sharedElement({ name: "machine-name-" + machine.id }))
            .children(name),
          h.span
            .class("ms-auto shrink-0")
            .children(
              diskNearlyFull
                ? Icon(h, TriangleAlert, "size-3.75 text-danger")
                : online
                  ? h.span.attr("aria-hidden", "true").class("block size-2 rounded-full bg-clean")
                  : h.span.class("text-xs text-ink-muted").children("Offline"),
            ),
        ),
        h.span
          .attr("id", "sidebar-" + machine.id)
          .children(
            h.span.class("sr-only").children(online ? "Online, " : "Offline"),
            diskNearlyFull && h.span.class("sr-only").children("disk nearly full, "),
            online && gauges(h, described, { live }),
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
    wide: Schema.Boolean,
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
    init: () => ({ search: "", folded: [], listed: false, wide: false }),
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
      ChangedWidth: ($, { wide }) => $.evolve({ wide }),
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
      HtmlSubscription.onMediaQuery(showsListBeside, (wide) => Message.ChangedWidth({ wide })),
    ],
    view: (h, { search, folded, listed, wide }) => {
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
        machines.map((described) => machineLink(h, described, { open, live: listed || wide }));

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
