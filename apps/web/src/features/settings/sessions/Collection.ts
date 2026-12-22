import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { agentBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import { agentNames } from "../../sessions/sessionsView.ts";
import { SettingsRow, SettingsSection } from "../SettingsSection.ts";
import { CollectedSessions, collectedText } from "./collectedText.ts";
import { CollectionSwitch } from "./CollectionSwitch.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

class CountCollection extends Query.Service<CountCollection>()("SessionSettings/counts", {
  args: { owner: Schema.String },
  success: CollectedSessions,
  error: ClientError,
  staleTime: "10 seconds",
  refetchInterval: "10 seconds",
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
  if (
    machine.connection._tag === "Offline" ||
    machine.connection.capabilities.allowedTiers.includes("sessions")
  ) {
    return null;
  }

  const reason = machine.connection.capabilities.policyReadable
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
  restore: false,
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
        return waitingForHub(h);
      }

      const counts = loadedValue(h.queries.counts);
      const cell = "px-3 py-3 text-start align-top first:ps-5 last:pe-5";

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
          SettingsRow(h, {
            title: "Machines and agents",
            description:
              "FleetFrog collects every session from the agents ticked here. Untick one to stop at once. Sessions already collected stay until you delete them.",
          }),
          fleet.machines.length === 0
            ? h.p
                .class("px-5 py-4 text-sm text-ink-muted")
                .children(
                  "No machines yet. ",
                  h.a
                    .attr("href", AppRoute.Pair.href())
                    .class("text-accent-text hover:underline")
                    .children("Add a machine"),
                )
            : h.table.class("w-full table-fixed text-sm").children(
                h.caption.class("sr-only").children("Session collection by machine and agent"),
                h.thead(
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
                        .children(agentNames[tool]),
                    ),
                  ),
                ),
                h.tbody.class("divide-y divide-line border-t border-line").children(
                  fleet.machines.map((machine) =>
                    h.tr.key(machine.id).children(
                      h.th
                        .attr("scope", "row")
                        .class(cell + " font-medium wrap-anywhere")
                        .children(machineLabel(machine), refusal(h, machine, fleet.hubVersion)),
                      machine.sessionCollection.map(({ tool, enabled }) =>
                        h.td
                          .key(tool)
                          .class(cell)
                          .children(
                            CollectionSwitch(h, {
                              key: `${machine.id}:${tool}`,
                              props: {
                                machineId: machine.id,
                                tool,
                                enabled,
                                label: `Collect ${agentNames[tool]} sessions on ${machineLabel(machine)}`,
                                count: collectedText(counts, { machine: machine.id, tool }),
                              },
                            }),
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
