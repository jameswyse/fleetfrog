import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { notice } from "#/ui/notice.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { supportedHistoryTools } from "@fleetfrog/protocol/domain/action";
import { agentBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { machinesWith } from "@fleetfrog/protocol/domain/machineFeature";

import { CollectedSessions, collectedText } from "./collectedText.ts";
import { CollectionSwitch } from "./CollectionSwitch.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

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

function refusal<M>(h: Html.H<M>, machine: Machine, hubVersion: string) {
  if (machine.connection._tag === "Offline") {
    return null;
  }

  const { capabilities } = machine.connection;

  if (capabilities.allowedTiers.includes("sessions")) {
    const supported = supportedHistoryTools(capabilities);

    const missing = machine.sessionCollection
      .filter(({ tool, enabled }) => enabled && !supported.includes(tool))
      .map(({ tool }) => agentNames[tool]);

    return missing.length === 0
      ? null
      : h.p
          .class("mt-0.5 text-ink-muted")
          .children(
            `Update the FleetFrog agent to collect ${new Intl.ListFormat("en-AU").format(missing)} sessions.`,
          );
  }

  const reason = capabilities.policyReadable
    ? "Stopped on the machine. To allow it, run "
    : "The policy file on this machine can’t be read. To replace it, run ";

  return h.p
    .class("mt-0.5 text-ink-muted")
    .children(
      ...(agentBehindHub(machine, hubVersion)
        ? [
            "Its agent is out of date, or its policy doesn’t allow sessions. Update the agent to see which.",
          ]
        : [
            reason,
            h.code.children("fleetfrog agent allow sessions"),
            " there after updating FleetFrog.",
          ]),
    );
}

const searchRef = Html.ref("Machine search", "input");

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  Cleared: {},
  FinishedSaving: { key: Schema.String, failure: Schema.NullOr(Schema.String) },
});

export const Collection = Html.component({
  name: "Collection",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.String,
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: fleetQuery,
    counts: { query: CountCollection, args: ({ props }) => ({ owner: props.owner }) },
  },
})
  .make({
    init: () => "",
    update: {
      FinishedSaving: ($, { key, failure }) => {
        const change = notice(`collection-${key}`);

        return $.send(ToastProvider, failure === null ? change.cleared : change.failed(failure));
      },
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
                "flex flex-wrap items-center justify-between gap-2 px-5 py-3 max-xs:px-3 text-sm",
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
                .children(
                  ...(fleet.machines.length === 0
                    ? [
                        "No machines yet. ",
                        h.a
                          .attr("href", AppRoute.Pair.href())
                          .class("text-accent-text hover:underline")
                          .children("Add a machine"),
                      ]
                    : [
                        "Agent sessions are off on every machine. Choose one in ",
                        h.a
                          .attr("href", AppRoute.Fleet.href())
                          .class("text-accent-text hover:underline")
                          .children("Fleet"),
                        " to turn them on in its settings.",
                      ]),
                )
            : h.ul
                .attrs({ role: "list", "aria-label": "Session collection by machine and agent" })
                .class("divide-y divide-line text-sm")
                .children(
                  machines.map((machine) =>
                    h.li
                      .key(machine.id)
                      .attr("hidden", matches.has(machine) ? undefined : "")
                      .class("px-5 py-3 max-xs:px-3")
                      .children(
                        h.h3.class("font-semibold wrap-anywhere").children(machineLabel(machine)),
                        refusal(h, machine, fleet.hubVersion),
                        h.ul
                          .attr("role", "list")
                          .class(
                            "mt-1 grid grid-cols-[repeat(auto-fill,minmax(min(9rem,100%),1fr))] sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-x-4 gap-y-1",
                          )
                          .children(
                            machine.sessionCollection.map(({ tool, enabled }) => {
                              const key = `${machine.id}:${tool}`;
                              const label = `Collect ${agentNames[tool]} sessions on ${machineLabel(machine)}`;

                              return h.li.key(tool).children(
                                CollectionSwitch(h, {
                                  key,
                                  props: {
                                    machineId: machine.id,
                                    tool,
                                    enabled,
                                    label,
                                    collected: collectedText(counts, {
                                      machine: machine.id,
                                      tool,
                                    }),
                                  },
                                  onEmit: (state) =>
                                    Message.FinishedSaving({
                                      key,
                                      failure:
                                        state._tag === "Failed" && !matches.has(machine)
                                          ? `${label}. ${state.message}`
                                          : null,
                                    }),
                                }),
                              );
                            }),
                          ),
                      ),
                  ),
                ),
        ],
      });
    },
  })
  .pipe(Component.provide(CountCollection.layer));
