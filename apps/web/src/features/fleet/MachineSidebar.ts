import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ArrowLeft, ChevronDown, Folder, TriangleAlert } from "lucide";

import { AppRoute, MachineTab } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Icon } from "#/ui/Icon.ts";
import { LucideSymbol, MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { sharedElement } from "#/ui/sharedElement.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { defaultFleetView } from "@fleetfrog/protocol/domain/preferences";

import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { describeFleet, fleetSections } from "./fleetView.ts";
import { Gauge } from "./Gauge.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { readingMetrics } from "./readingSeries.ts";
import { percent } from "./systemFormat.ts";

import type { FleetMachine, FleetSection } from "./fleetView.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  ToggledGroup: { id: MachineGroupId },
  ToggledList: {},
  ChoseMachine: {},
  OpenedMachine: {},
});
type Message = typeof Message.Type;

const revealOpenMachine = Mount.make(
  "RevealOpenMachine",
  {
    args: {
      machineId: Schema.NullOr(MachineId),
      loaded: Schema.Boolean,
      listed: Schema.Boolean,
      searching: Schema.Boolean,
    },
  },
  (list: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.filter(({ searching }) => !searching),
      Stream.runForEach(() =>
        Effect.sync(() => {
          const row = list.querySelector("[aria-current=page]")?.getBoundingClientRect();
          const area = list.getBoundingClientRect();

          if (row && (row.top < area.top || row.bottom > area.bottom)) {
            list.scrollTop += row.top - area.top - (area.height - row.height) / 2;
          }
        }),
      ),
      Effect.as(Component.noop),
    ),
);

const searchRef = Html.ref("Sidebar search", "input");

function gauges(h: Html.H<Message>, machine: FleetMachine) {
  return h.span.class("mt-2 grid grid-cols-3 gap-3").children(
    readingMetrics.map((metric) => {
      const share = machine[metric];
      const problem = metric === "disk" && machine.diskNearlyFull;

      return h.span
        .key(metric)
        .class("grid gap-1")
        .children(
          h.span
            .class(
              "flex items-center gap-1.5 text-xs font-medium tabular-nums " +
                (problem ? "text-danger" : ""),
            )
            .children(
              Icon(h, readingIcons[metric], "size-3.25 " + (problem ? "" : "text-ink-muted")),
              h.span.class("sr-only").children(readingLabels[metric] + " "),
              share === null ? "–" : percent.format(share),
              h.span.class("sr-only").children(","),
            ),
          Gauge(h, { share: share ?? 0, problem, ticks: false }),
        );
    }),
  );
}

function machineLink(
  h: Html.H<Message>,
  described: FleetMachine,
  { current, tab }: { current: boolean; tab: MachineTab | undefined },
) {
  const { machine, name, online, diskNearlyFull } = described;

  return h.li.key(machine.id).children(
    h.a
      .attrs({
        href: AppRoute.Machine.href({
          params: { machineId: machine.id },
          search: tab === undefined ? {} : { tab },
        }),
        "aria-current": current ? "page" : undefined,
        "aria-label": name,
        "aria-describedby": "sidebar-" + machine.id,
      })
      .on("click", Message.ChoseMachine())
      .class(
        "block rounded-lg px-2.5 py-2 ring-inset focus-visible:-outline-offset-2 " +
          (current ? "bg-accent-soft ring-[1.5px] ring-accent" : "hover:bg-ink/6"),
      )
      .children(
        h.span.class("flex items-center gap-2.5").children(
          h.span
            .class("shared-element")
            .onMount(sharedElement({ name: "machine-art-" + machine.id }))
            .children(
              MachineArt(h, {
                key: "art",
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
            online && gauges(h, described),
          ),
      ),
  );
}

export const MachineSidebar = Html.component({
  name: "MachineSidebar",
  props: Schema.Struct({
    machineId: Schema.NullOr(MachineId),
    tab: Schema.UndefinedOr(MachineTab),
  }),
  model: Schema.Struct({
    search: Schema.String,
    folded: Schema.Array(MachineGroupId),
    listed: Schema.Boolean,
  }),
  message: Message,
  restore: false,
  queries: {
    fleet: fleetQuery,
    preferences: { query: CurrentPreferences, args: () => ({}) },
  },
}).make({
  init: () => ({ search: "", folded: [], listed: false }),
  onPropsChange: ({ machineId }, previous) =>
    machineId === previous.machineId ? undefined : Message.OpenedMachine(),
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
        ({ id }) => id === $.props.machineId,
      );

      return $.evolve({
        folded: (folded) => folded.filter((id) => id !== opened?.groupId),
      });
    },
  },
  subscriptions: () => [
    HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
  ],
  view: (h, { search, folded, listed }) => {
    const { machineId, tab } = h.props;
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
            sort: view.sort,
            grouped: view.grouped,
          }).filter(({ machines }) => machines.length > 0);

    const list = (machines: FleetSection["machines"]) =>
      machines.map((described) =>
        machineLink(h, described, { current: described.machine.id === machineId, tab }),
      );

    return h.nav.attr("aria-label", "Machines").children(
      h.div.class("flex items-center gap-2 border-b border-line p-3").children(
        h.a
          .attrs({
            href: AppRoute.Fleet.href(),
            "aria-label": "All machines",
            title: "All machines",
          })
          .class(
            "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
          )
          .children(Icon(h, ArrowLeft, "size-4.5 rtl:-scale-x-100")),
        SearchBox(h, {
          inputRef: searchRef,
          label: "Search machines",
          placeholder: "Search",
          value: search,
          className: "min-w-0 flex-1",
          onSearch: (text) => Message.Searched({ search: text }),
          onClear: Message.ClearedSearch(),
        }),
        h.button
          .attrs({
            type: "button",
            "aria-label": "Machine list",
            "aria-expanded": listed ? "true" : "false",
          })
          .on("click", Message.ToggledList())
          .class(
            "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink md:hidden",
          )
          .children(Icon(h, ChevronDown, "size-4.5 " + (listed ? "rotate-180" : ""))),
      ),
      h.div
        .class(
          "relative max-h-[min(18rem,50dvh)] space-y-px overflow-y-auto overscroll-contain pb-4 md:max-h-[calc(100dvh-11.8rem)] lg:max-h-[calc(100dvh-var(--app-header-height)-3.8rem)] " +
            (listed ? "" : "max-md:hidden"),
        )
        .onMount(revealOpenMachine({ machineId, loaded: fleet !== null, listed, searching }))
        .children(
          h.p
            .attr("role", "status")
            .class("px-4 py-6 text-center text-ink-muted empty:sr-only empty:p-0")
            .children(searching && sections.length === 0 && "No machines match."),
          sections.map(({ group, machines }) => {
            if (group === null) {
              return h.ul.key("other").class("space-y-0.5 px-2.5 py-2").children(list(machines));
            }

            const open = searching || !folded.includes(group.id);
            const full = machines.filter(({ diskNearlyFull }) => diskNearlyFull).length;
            const listId = "sidebar-group-" + group.id;

            return h.div
              .key(group.id)
              .class("project-group px-2.5 py-1")
              .attr("data-color", group.color ?? "none")
              .children(
                h.button
                  .attrs({
                    type: "button",
                    "aria-expanded": open ? "true" : "false",
                    "aria-controls": open ? listId : undefined,
                  })
                  .on("click", Message.ToggledGroup({ id: group.id }))
                  .class(
                    "flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-start font-medium hover:bg-ink/6",
                  )
                  .children(
                    Icon(
                      h,
                      ChevronDown,
                      "text-ink-muted " + (open ? "" : "-rotate-90 rtl:rotate-90"),
                    ),
                    h.span.class("group-mark").children(
                      group.icon === null
                        ? Icon(h, Folder, "size-4.5")
                        : LucideSymbol(h, {
                            key: "icon",
                            name: group.icon,
                            className: "size-4.5",
                          }),
                    ),
                    h.span
                      .class("shared-element min-w-0 truncate")
                      .onMount(sharedElement({ name: "machines-" + group.id }))
                      .children(group.name),
                    !open &&
                      full > 0 &&
                      h.span
                        .class("text-danger")
                        .children(
                          Icon(h, TriangleAlert, "size-3.75"),
                          h.span.class("sr-only").children("Has a disk that is nearly full"),
                        ),
                    h.span
                      .class("ms-auto text-xs font-normal text-ink-muted tabular-nums")
                      .children(String(machines.length)),
                  ),
                open &&
                  h.ul
                    .attr("id", listId)
                    .class(
                      "relative ms-4 space-y-0.5 ps-2 pb-1 before:absolute before:inset-y-1 before:start-0 before:border-s before:border-ink-muted/35",
                    )
                    .children(list(machines)),
              );
          }),
        ),
    );
  },
});
