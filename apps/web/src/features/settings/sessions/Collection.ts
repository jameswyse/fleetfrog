import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { supportedHistoryTools } from "@fleetfrog/protocol/domain/action";
import { agentBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { machinesWith } from "@fleetfrog/protocol/domain/machineFeature";

import { CollectedSessions, collectedText } from "./collectedText.ts";
import { CollectionSwitch, collectionSwitchId } from "./CollectionSwitch.ts";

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
      : h.span
          .class("mt-0.5 block font-normal text-ink-muted")
          .children(
            `Update the FleetFrog agent to collect ${new Intl.ListFormat("en-AU").format(missing)} sessions.`,
          );
  }

  const reason = capabilities.policyReadable
    ? "Stopped on the machine. To allow it, run "
    : "The policy file on this machine can’t be read. To replace it, run ";

  return h.span
    .class("mt-0.5 block font-normal text-ink-muted")
    .children(
      ...(agentBehindHub(machine, hubVersion)
        ? [
            "Its agent is out of date, or its policy doesn’t allow sessions. Update the agent to see which.",
          ]
        : [reason, h.code.children("fleetfrog allow sessions"), " there."]),
    );
}

export const Collection = Html.component({
  name: "Collection",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    fleet: fleetQuery,
    counts: { query: CountCollection, args: ({ props }) => ({ owner: props.owner }) },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const fleet = currentFleet(h.queries.fleet);

      if (fleet === null) {
        return waitingForHub(h, h.queries.fleet, "settings");
      }

      const machines = machinesWith(fleet.machines, "sessions");
      const counts = loadedValue(h.queries.counts);

      const cell =
        "px-5 py-2 max-xs:px-3 text-start align-top wrap-anywhere max-xs:wrap-break-word @5xl:px-1.5 @5xl:py-3 @5xl:first:ps-5 @5xl:last:pe-3 @7xl:px-3 @7xl:last:pe-5";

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
            h.p
              .class("px-5 py-3 max-xs:px-3 text-sm text-ink-muted")
              .children("Turning one off keeps the sessions already collected."),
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
            : h.div.class("@container").children(
                h.table.class("w-full table-fixed text-sm @max-5xl:block").children(
                  h.caption.class("sr-only").children("Session collection by machine and agent"),
                  h.thead.class("@max-5xl:sr-only").children(
                    h.tr.class("text-ink-muted").children(
                      h.th
                        .attr("scope", "col")
                        .class(cell + " font-normal")
                        .children("Machine"),
                      HistoryTool.literals.map((tool) =>
                        h.th
                          .key(tool)
                          .attr("scope", "col")
                          .class(cell + " font-normal")
                          .children(
                            h.span
                              .class(
                                "flex flex-col items-start gap-1 @7xl:flex-row @7xl:items-center @7xl:gap-2",
                              )
                              .children(AgentIcon(h, tool), agentNames[tool]),
                          ),
                      ),
                    ),
                  ),
                  h.tbody
                    .class("divide-y divide-line border-t border-line @max-5xl:block")
                    .children(
                      machines.map((machine) =>
                        h.tr
                          .key(machine.id)
                          .class("@max-5xl:block @max-5xl:py-2")
                          .children(
                            h.th
                              .attr("scope", "row")
                              .class(cell + " font-semibold @max-5xl:block")
                              .children(
                                machineLabel(machine),
                                refusal(h, machine, fleet.hubVersion),
                              ),
                            machine.sessionCollection.map(({ tool, enabled }) =>
                              h.td
                                .key(tool)
                                .class(
                                  cell +
                                    " @max-5xl:grid @max-5xl:grid-cols-2 @max-5xl:gap-2 max-xs:grid-cols-1",
                                )
                                .children(
                                  h.label
                                    .class(
                                      "flex cursor-pointer items-center gap-2 self-start @5xl:hidden",
                                    )
                                    .attr("for", collectionSwitchId(machine.id, tool))
                                    .children(AgentIcon(h, tool), agentNames[tool]),
                                  CollectionSwitch(h, {
                                    key: `${machine.id}:${tool}`,
                                    props: {
                                      machineId: machine.id,
                                      tool,
                                      enabled,
                                      label: `Collect ${agentNames[tool]} sessions on ${machineLabel(machine)}`,
                                      collected: collectedText(counts, {
                                        machine: machine.id,
                                        tool,
                                      }),
                                    },
                                  }),
                                ),
                            ),
                          ),
                      ),
                    ),
                ),
              ),
        ],
      });
    },
  })
  .pipe(Component.provide(CountCollection.layer));
