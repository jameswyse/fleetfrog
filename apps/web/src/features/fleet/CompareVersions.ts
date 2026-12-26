import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Chip } from "#/ui/Chip.ts";
import { ClosePanel, closePanel } from "#/ui/closePanel.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { comparedToolNames, compareAgents, compareVersionsTitle } from "./agentVersions.ts";

import type { View } from "effect/ui";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { ComparedAgent } from "./agentVersions.ts";

const mostNamed = 8;

const Message = UiSchema.TaggedEnum({ NamedAll: { id: Schema.String }, Closed: {} });
type Message = typeof Message.Type;

function machineNames(
  h: Html.H<Message>,
  id: string,
  machines: ReadonlyArray<Machine>,
  namedAll: ReadonlyArray<string>,
) {
  const named =
    machines.length <= mostNamed + 1 || namedAll.includes(id)
      ? machines
      : machines.slice(0, mostNamed);

  const more = machines.length - named.length;

  return h.div.class("min-w-0").children(
    h.ul.class("flex flex-wrap gap-x-1.5").children(
      named.map((machine, index) =>
        h.li
          .key(machine.id)
          .class("min-w-0 wrap-anywhere")
          .children(
            machineLabel(machine),
            machine.connection._tag === "Offline" &&
              h.span.class("text-ink-muted").children(" (offline)"),
            index < named.length - 1 && ",",
          ),
      ),
    ),
    more > 0 &&
      h.button
        .attr("type", "button")
        .on("click", Message.NamedAll({ id }))
        .class("min-h-7 rounded font-medium text-accent-text hover:underline")
        .children(`Show ${more} more`),
  );
}

function versionRow(
  h: Html.H<Message>,
  {
    key,
    label,
    machines,
    namedAll,
  }: {
    readonly key: string;
    readonly label: View.Content<Message>;
    readonly machines: ReadonlyArray<Machine>;
    readonly namedAll: ReadonlyArray<string>;
  },
) {
  return h.div
    .key(key)
    .class("grid grid-cols-[11rem_minmax(0,1fr)] gap-x-4 py-2 max-sm:grid-cols-1")
    .children(
      h.dt.class("min-w-0").children(label),
      h.dd.class("min-w-0").children(machineNames(h, key, machines, namedAll)),
    );
}

function differingAgent(
  h: Html.H<Message>,
  { tool, groups, behind }: ComparedAgent,
  namedAll: ReadonlyArray<string>,
) {
  return h.section.key(tool).children(
    h.h3
      .class("flex items-center gap-2 text-base font-semibold")
      .children(
        comparedToolNames[tool],
        behind > 0 && Chip(h, "changes").children(`${behind} behind`),
      ),
    h.dl.class("mt-1 divide-y divide-line").children(
      groups.map(({ version, machines }, index) =>
        versionRow(h, {
          key: `${tool}/${version ?? ""}`,
          label: h.span.children(
            h.span
              .class(version === null ? "text-ink-muted" : "wrap-anywhere tabular-nums")
              .children(version ?? "Version unknown"),
            index === 0 && behind > 0 && h.span.class("text-ink-muted").children(" newest"),
          ),
          machines,
          namedAll,
        }),
      ),
    ),
  );
}

function matchingAgents(
  h: Html.H<Message>,
  agents: ReadonlyArray<ComparedAgent>,
  namedAll: ReadonlyArray<string>,
) {
  return h.section.key("matching").children(
    h.h3.class("text-base font-semibold").children("No differences found"),
    h.dl.class("mt-1 divide-y divide-line").children(
      agents.flatMap(({ tool, groups }) =>
        groups.map(({ version, machines }) =>
          versionRow(h, {
            key: tool,
            label: h.span.children(
              comparedToolNames[tool],
              h.span
                .class("wrap-anywhere text-ink-muted tabular-nums")
                .children(` ${version ?? "version unknown"}`),
            ),
            machines,
            namedAll,
          }),
        ),
      ),
    ),
  );
}

export const CompareVersions = Html.component({
  name: "CompareVersions",
  props: Schema.Struct({ closesTo: AppRoute }),
  model: Schema.Struct({ namedAll: Schema.Array(Schema.String) }),
  message: Message,
  queries: { fleet: fleetQuery },
})
  .make({
    init: () => ({ namedAll: [] }),
    update: {
      NamedAll: ($, { id }) => $.evolve({ namedAll: (namedAll) => [...namedAll, id] }),
      Closed: ($) => $.run(closePanel($.props.closesTo)),
    },
    view: (h, { namedAll }) => {
      const fleet = currentFleet(h.queries.fleet);

      const content = () => {
        if (fleet === null) {
          return [waitingForHub(h, h.queries.fleet, "pane")];
        }

        const { differing, matching, missing, unreported } = compareAgents(fleet.machines);

        return [
          h.p
            .class("text-ink-muted")
            .children(
              differing.length + matching.length === 0
                ? "No coding agents found on your machines yet."
                : "The versions installed on your machines. FleetFrog doesn’t check for new releases.",
            ),
          ...differing.map((agent) => differingAgent(h, agent, namedAll)),
          matching.length > 0 && matchingAgents(h, matching, namedAll),
          missing.length > 0 &&
            h.section
              .key("missing")
              .children(
                h.h3.class("text-base font-semibold").children("Not installed on any machine"),
                h.p
                  .class("mt-1 text-ink-muted")
                  .children(missing.map((tool) => comparedToolNames[tool]).join(", ")),
              ),
          unreported.length > 0 &&
            h.section
              .key("unreported")
              .children(
                h.h3.class("text-base font-semibold").children("Not known yet"),
                h.p
                  .class("mt-1 mb-1 text-ink-muted")
                  .children(
                    "These machines need a newer FleetFrog agent, or haven’t reported since it was updated.",
                  ),
                machineNames(h, "unreported", unreported, namedAll),
              ),
        ];
      };

      return Dialog(h, {
        key: "versions",
        title: compareVersionsTitle,
        open: true,
        onClose: Message.Closed(),
        content: [h.div.class("space-y-6 text-sm").children(...content())],
      });
    },
  })
  .pipe(Component.provide(ClosePanel.layer));
