import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentSnapshot, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { SettingsRow, SettingsSection } from "../settings/SettingsSection.ts";
import { UsageSummary } from "../usage/UsageSummary.ts";
import { AgentUpdate } from "./AgentUpdate.ts";
import { OverviewRoute } from "./FleetOverview.ts";
import { describeMachine } from "./fleetView.ts";
import { MachineConfiguration } from "./MachineConfiguration.ts";
import { MachineFacts, sectionTitle } from "./MachineFacts.ts";
import { MachineHeader } from "./MachineHeader.ts";
import { MachineNotices } from "./MachineNotices.ts";
import { MachinePerformance } from "./MachinePerformance.ts";
import { MachineProjects } from "./MachineProjects.ts";
import { MachineRepositories } from "./MachineRepositories.ts";
import { ActionsText } from "./MachineStatus.ts";
import { RemoveMachineDialog } from "./RemoveMachineDialog.ts";
import { unpairedMachine } from "./unpairedMachine.ts";

const tabs = [
  { tab: undefined, label: "Overview" },
  { tab: "repos", label: "Repos" },
  { tab: "settings", label: "Settings" },
] as const;

const Message = UiSchema.TaggedEnum({
  RequestedRemoval: { machine: Machine },
  CancelledRemoval: {},
  RemovedMachine: {},
});

export const MachinePage = Html.component({
  name: "MachinePage",
  props: Schema.Struct({
    route: AppRoute.subset(["Machine"]),
    owner: Schema.NullOr(Schema.String),
    overview: OverviewRoute,
  }),
  model: Schema.Struct({ removing: Schema.NullOr(Machine) }),
  message: Message,
  queries: { fleet: fleetQuery },
}).make({
  init: () => ({ removing: null }),
  update: {
    RequestedRemoval: ($, { machine }) => $.evolve({ removing: machine }),
    CancelledRemoval: ($) => $.evolve({ removing: null }),
    RemovedMachine: ($) =>
      $.evolve({ removing: null }).run(Command.asNoop(Router.push(AppRoute, $.props.overview))),
  },
  head: ({ props, queries }) => {
    const machine = currentSnapshot(queries.fleet)?.fleet.machines.find(
      ({ id }) => id === props.route.params.machineId,
    );

    return machine === undefined ? [] : [Head.title(machineLabel(machine) + " · FleetFrog")];
  },
  view: (h, { removing }) => {
    const { route, owner } = h.props;
    const { machineId } = route.params;
    const snapshot = currentSnapshot(h.queries.fleet);

    if (snapshot === null) {
      return waitingForHub(h, h.queries.fleet, "page");
    }

    const { fleet, receivedAt } = snapshot;

    const machine =
      fleet.machines.find(({ id }) => id === machineId) ??
      (removing?.id === machineId ? removing : null);

    if (machine === null) {
      return unpairedMachine(h);
    }

    const { tab, ...charted } = route.search;
    const described = describeMachine(fleet, machine);
    const requestRemoval = Message.RequestedRemoval({ machine });

    const content = {
      overview: () => [
        MachineNotices(h, { described, hubVersion: fleet.hubVersion }),
        MachinePerformance(h, { key: "performance", props: { route, machine } }),
        owner !== null && MachineProjects(h, { key: "projects", props: { owner, machineId } }),
        h.div
          .class("space-y-6 peer-aria-busy/projects:invisible")
          .children(
            owner !== null &&
              UsageSummary(h, { key: "usage", props: { owner, route, titleClass: sectionTitle } }),
            h.div.class("peer-aria-busy/usage:invisible").children(MachineFacts(h, { machine })),
          ),
      ],
      repos: () => [MachineRepositories(h, { fleet, machine })],
      settings: () => [
        MachineConfiguration(h, {
          key: "configuration",
          props: { fleet, machine, receivedAt },
        }),
        SettingsSection(h, {
          title: "Agent",
          children: [
            AgentUpdate(h, { key: "update", props: { fleet, machine } }),
            SettingsRow(h, {
              title: "What the hub can do",
              description: ActionsText(h, { machine }),
            }),
            SettingsRow(h, {
              title: "Pair again",
              description:
                "Reconnect this machine when the hub has a new address, or after you reinstall its system. It keeps its name, settings and history.",
              control: h.a
                .attr("href", AppRoute.Pair.href({ search: { machine: machineId } }))
                .class(
                  "inline-flex min-h-9 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-raised",
                )
                .children("Pair again"),
            }),
            SettingsRow(h, {
              title: "Remove machine",
              control: Button(h, { tone: "danger", onPress: requestRemoval }).children(
                "Remove machine…",
              ),
            }),
          ],
        }),
      ],
    };

    return h.div
      .key(machineId)
      .class("details-page @container mx-auto max-w-7xl space-y-5")
      .children(
        MachineHeader(h, {
          key: "header",
          props: { machine },
          onEmit: () => requestRemoval,
        }),
        h.nav
          .attr("aria-label", "Machine")
          .class("flex gap-1 border-b border-line")
          .children(
            tabs.map(({ tab: name, label }) =>
              h.a
                .key(label)
                .attrs({
                  href: AppRoute.Machine.href({
                    params: { machineId },
                    search: name === undefined ? charted : { ...charted, tab: name },
                  }),
                  "aria-current": tab === name ? "page" : undefined,
                })
                .class(
                  "relative inline-flex min-h-10.5 items-center gap-2 rounded-t-md px-3 font-medium text-ink-muted hover:bg-surface-raised hover:text-ink focus-visible:-outline-offset-2 aria-[current]:text-ink aria-[current]:after:absolute aria-[current]:after:inset-x-3 aria-[current]:after:-bottom-px aria-[current]:after:h-0.5 aria-[current]:after:bg-accent",
                )
                .children(
                  label,
                  name === "repos" &&
                    h.span
                      .class("text-xs font-normal tabular-nums")
                      .children(String(described.repositories.total)),
                ),
            ),
          ),
        h.div
          .key(tab ?? "overview")
          .class("space-y-6")
          .children(content[tab ?? "overview"]()),
        removing !== null &&
          RemoveMachineDialog(h, {
            key: "remove",
            props: { machine: removing },
            onEmit: (event) => event,
          }),
      );
  },
});
