import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Chip } from "#/ui/Chip.ts";
import { ClosePanel, closePanel } from "#/ui/closePanel.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";

import { comparedToolNames, compareTools, listAgents } from "./toolVersions.ts";

import type { View } from "effect/ui";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { ToolComparison } from "./toolVersions.ts";

const mostNamed = 8;

const Message = UiSchema.TaggedEnum({ Closed: {} });
type Message = typeof Message.Type;

const nameList = (h: Html.H<Message>, key: string, machines: ReadonlyArray<Machine>) =>
  h.ul.class("flex flex-wrap gap-x-1.5").children(
    machines.map((machine, index) =>
      h.li
        .key(machine.id)
        .class("min-w-0 wrap-anywhere")
        .children(
          MachineLabel(h, { key: key + machine.id, machine }),
          machine.connection._tag === "Offline" &&
            h.span.class("text-ink-muted").children(" (offline)"),
          index < machines.length - 1 && ",",
        ),
    ),
  );

function machineNames(h: Html.H<Message>, key: string, machines: ReadonlyArray<Machine>) {
  const named = machines.length <= mostNamed + 1 ? machines : machines.slice(0, mostNamed);
  const rest = machines.slice(named.length);

  return h.div
    .class("min-w-0")
    .children(
      nameList(h, key, named),
      rest.length > 0 &&
        h.details.children(
          h.summary
            .class("w-fit cursor-pointer rounded py-1 font-medium text-accent-text hover:underline")
            .children(`${rest.length} more`),
          nameList(h, key, rest),
        ),
    );
}

function versionRow(
  h: Html.H<Message>,
  {
    key,
    label,
    machines,
  }: {
    readonly key: string;
    readonly label: View.Content<Message>;
    readonly machines: ReadonlyArray<Machine>;
  },
) {
  return h.div
    .key(key)
    .class("grid grid-cols-[11rem_minmax(0,1fr)] gap-x-4 py-2 max-sm:grid-cols-1")
    .children(
      h.dt.class("min-w-0").children(label),
      h.dd.class("min-w-0").children(machineNames(h, key, machines)),
    );
}

function differingTool(h: Html.H<Message>, { tool, groups, behind }: ToolComparison) {
  return h.section.key(tool).children(
    h.h3
      .class("flex flex-wrap items-center gap-2 text-base font-semibold")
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
        }),
      ),
    ),
  );
}

function matchingTools(h: Html.H<Message>, tools: ReadonlyArray<ToolComparison>) {
  return h.section.key("matching").children(
    h.h3.class("text-base font-semibold").children("No differences reported"),
    h.dl.class("mt-1 divide-y divide-line").children(
      tools.flatMap(({ tool, groups }) =>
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
          }),
        ),
      ),
    ),
  );
}

export const CompareVersions = Html.component({
  name: "CompareVersions",
  props: Schema.Struct({ closesTo: AppRoute }),
  model: Schema.Null,
  message: Message,
  queries: { fleet: fleetQuery },
})
  .make({
    init: () => null,
    update: {
      Closed: ($) => $.run(closePanel($.props.closesTo)),
    },
    view: (h) => {
      const fleet = currentFleet(h.queries.fleet);

      const content = () => {
        if (fleet === null) {
          return [waitingForHub(h, h.queries.fleet, "pane", "Hub")];
        }

        const { differing, matching, missing, unreported } = compareTools(fleet.machines);

        return [
          h.p
            .class("text-ink-muted")
            .children(
              differing.length + matching.length === 0
                ? "No coding agents or developer tools found yet."
                : "The counts show how many machines are behind the newest version reported for each tool. FleetFrog doesn't check for new releases.",
            ),
          ...differing.map((tool) => differingTool(h, tool)),
          matching.length > 0 && matchingTools(h, matching),
          missing.length > 0 &&
            h.section
              .key("missing")
              .children(
                h.h3
                  .class("text-base font-semibold")
                  .children(
                    unreported.length === 0
                      ? "Not installed on any machine"
                      : "Not installed on the machines checked so far",
                  ),
                h.p.class("mt-1 text-ink-muted").children(listAgents(missing)),
              ),
          unreported.length > 0 &&
            h.section
              .key("unreported")
              .children(
                h.h3.class("text-base font-semibold").children("Coding agents not known yet"),
                h.p
                  .class("mt-1 mb-1 text-ink-muted")
                  .children(
                    "The FleetFrog agent on these machines needs an update, or hasn’t finished its first check.",
                  ),
                machineNames(h, "unreported", unreported),
              ),
        ];
      };

      return Dialog(h, {
        key: "versions",
        title: "Tool versions",
        open: true,
        onClose: Message.Closed(),
        content: [h.div.class("space-y-6 text-sm").children(...content())],
      });
    },
  })
  .pipe(Component.provide(ClosePanel.layer));
