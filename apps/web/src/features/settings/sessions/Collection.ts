import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { type Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { machinesWith } from "@fleetfrog/protocol/domain/machineFeature";

import { CollectedSessions } from "./collectedText.ts";
import { MachineCollection } from "./MachineCollection.ts";

class CountCollection extends Query.Service<CountCollection>()("SessionSettings/counts", {
  args: { owner: Schema.String },
  success: CollectedSessions,
  error: ClientError,
  ...pushed,
  reactivityKeys: () => ["sessions"],
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) =>
      OwnerClient.use((api) =>
        api.request(owner, (client) =>
          Effect.all(
            { reported: client("CollectionCounts", {}), held: client("SessionCounts", {}) },
            { concurrency: 2 },
          ),
        ),
      ),
    ),
  );
}

const searchRef = Html.ref("Machine search", "input");

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  Cleared: {},
});

function noMachinesText(h: Html.H<typeof Message.Type>, machines: ReadonlyArray<Machine>) {
  if (machines.length === 0) {
    return [
      "No machines yet. ",
      h.a
        .attr("href", AppRoute.Pair.href())
        .class("text-accent-text hover:underline")
        .children("Add a machine"),
    ];
  }

  if (!machines.some((machine) => supports(machine, "sessions"))) {
    return ["The agents on your machines don't report coding sessions."];
  }

  return [
    "Agent sessions are off on every machine. Choose one in ",
    h.a
      .attr("href", AppRoute.Fleet.href())
      .class("text-accent-text hover:underline")
      .children("Fleet"),
    " to turn them on in its settings.",
  ];
}

export const Collection = Html.component({
  name: "Collection",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.String,
  message: Message,
  queries: {
    fleet: fleetQuery,
    counts: { query: CountCollection, args: ({ props }) => ({ owner: props.owner }) },
  },
})
  .make({
    init: () => "",
    update: {
      Searched: ($, { search }) => $.set(search),
      Cleared: ($) => $.set("").run(HtmlCommand.focus(searchRef, () => Component.noop)),
    },
    view: (h, search) => {
      const fleet = currentFleet(h.queries.fleet);

      if (fleet === null) {
        return waitingForHub(h, h.queries.fleet, "settings", "Hub");
      }

      const machines = machinesWith(fleet.machines, "sessions");
      const counts = loadedValue(h.queries.counts);
      const query = search.trim().toLowerCase();

      const matches = new Set(
        machines.filter(
          (machine) =>
            machineLabel(machine).toLowerCase().includes(query) ||
            machine.info.hostname.toLowerCase().includes(query),
        ),
      );

      return SettingsSection(h, {
        title: "Collection",
        status: h.p
          .attr("role", "status")
          .class("text-sm text-danger")
          .children(
            AsyncResult.isFailure(h.queries.counts) &&
              "Couldn’t count the collected sessions. Retrying…",
          ),
        children: [
          machines.length > 0 &&
            h.div
              .class(
                "flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3 max-xs:px-3 text-sm",
              )
              .children(
                h.p
                  .class("text-ink-muted")
                  .children("Turning off collection keeps existing sessions."),
                (machines.length > 1 || search !== "") &&
                  SearchBox(h, {
                    inputRef: searchRef,
                    label: "Search machines",
                    placeholder: "Search machines",
                    shortcut: false,
                    value: search,
                    className: "w-full sm:max-w-64 max-md:h-11",
                    onSearch: (value) => Message.Searched({ search: value }),
                    onClear: Message.Cleared(),
                    onEscape: Message.Cleared(),
                  }),
              ),
          machines.length > 0 &&
            h.p
              .attr("role", "status")
              .class(
                "empty:sr-only not-empty:px-5 not-empty:py-4 max-xs:not-empty:px-3 text-sm text-ink-muted",
              )
              .children(matches.size === 0 && "No matching machines"),
          machines.length === 0
            ? h.p
                .class("px-5 py-4 max-xs:px-3 text-sm text-ink-muted")
                .children(noMachinesText(h, fleet.machines))
            : h.ul
                .attrs({ role: "list", "aria-label": "Session collection by machine and agent" })
                .class("text-sm")
                .children(
                  machines.map((machine) =>
                    MachineCollection(h, {
                      key: machine.id,
                      props: {
                        machine,
                        counts,
                        hubVersion: fleet.hubVersion,
                        visible: matches.has(machine),
                      },
                    }),
                  ),
                ),
        ],
      });
    },
  })
  .pipe(Component.provide(CountCollection.layer));
