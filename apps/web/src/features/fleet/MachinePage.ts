import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, currentSnapshot, fleetQuery, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { UsageSummary } from "../usage/UsageSummary.ts";
import { AgentUpdate } from "./AgentUpdate.ts";
import { CodingAgents } from "./CodingAgents.ts";
import { OverviewRoute } from "./FleetOverview.ts";
import { describeMachine } from "./fleetView.ts";
import { MachineConfiguration } from "./MachineConfiguration.ts";
import { MachineDisks } from "./MachineDisks.ts";
import { MachineDiskUse } from "./MachineDiskUse.ts";
import { MachineFacts, sectionTitle } from "./MachineFacts.ts";
import { MachineFeatures } from "./MachineFeatures.ts";
import { MachineHeader } from "./MachineHeader.ts";
import { MachineNotices } from "./MachineNotices.ts";
import { MachinePerformance } from "./MachinePerformance.ts";
import { MachineProjects } from "./MachineProjects.ts";
import { MachineRepositories } from "./MachineRepositories.ts";
import { ActionsText } from "./MachineStatus.ts";
import { machineTabs, shownTab } from "./machineTabs.ts";
import { RemoveMachineDialog } from "./RemoveMachineDialog.ts";
import { unpairedMachine } from "./unpairedMachine.ts";

const Message = UiSchema.TaggedEnum({
  RequestedRemoval: { machine: Machine },
  CancelledRemoval: {},
  RemovedMachine: {},
  ComparedVersions: {},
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
  queries: {
    fleet: fleetQuery,
    details: {
      ...repositoryQuery,
      args: ({ props: { route }, queries: { fleet } }) => {
        const machine = currentFleet(fleet)?.machines.find(
          ({ id }) => id === route.params.machineId,
        );

        const tab = machine && shownTab(machine, route.search.tab);

        return tab === "repos" || tab === "disk" ? repositoryQuery.args() : undefined;
      },
    },
  },
}).make({
  init: () => ({ removing: null }),
  update: {
    RequestedRemoval: ($, { machine }) => $.evolve({ removing: machine }),
    CancelledRemoval: ($) => $.evolve({ removing: null }),
    RemovedMachine: ($) =>
      $.evolve({ removing: null }).run(Command.asNoop(Router.push(AppRoute, $.props.overview))),
    ComparedVersions: ($) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, { compare: true }, { history: "push" }).pipe(
          Command.asNoop,
        ),
      ),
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
    const details = currentSnapshot(h.queries.details);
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

    const { tab: requested, ...charted } = route.search;
    const { features } = machine;
    const tabs = machineTabs.filter(({ tab }) => shownTab(machine, tab) === tab);
    const tab = shownTab(machine, requested);
    const described = describeMachine(snapshot, machine);
    const actions = ActionsText(h, { machine });
    const requestRemoval = Message.RequestedRemoval({ machine });

    const content = {
      overview: () => [
        MachineNotices(h, described),
        MachinePerformance(h, { key: "performance", props: { route, machine } }),
        MachineDisks(h, { key: "disks", props: { machine } }),
        owner !== null &&
          (features.repositories || features.sessions) &&
          MachineProjects(h, { key: "projects", props: { owner, machineId } }),
        h.div.class("space-y-6 peer-aria-busy/projects:invisible").children(
          owner !== null &&
            features.sessions &&
            UsageSummary(h, { key: "usage", props: { owner, route, titleClass: sectionTitle } }),
          h.div.class("peer-aria-busy/usage:invisible").children(
            MachineFacts(h, {
              described,
              codingAgents: CodingAgents(h, {
                machine,
                hubVersion: fleet.hubVersion,
                compare: Message.ComparedVersions(),
              }),
            }),
          ),
        ),
      ],
      repos: () => [
        details === null
          ? waitingForHub(h, h.queries.details, "pane")
          : MachineRepositories(h, { fleet: details.fleet, machine }),
      ],
      disk: () => [
        details === null
          ? waitingForHub(h, h.queries.details, "pane")
          : MachineDiskUse(h, { key: "disk-use", props: { fleet: details.fleet, machine } }),
      ],
      settings: () => [
        MachineConfiguration(h, {
          key: "configuration",
          props: { fleet, machine },
        }),
        MachineFeatures(h, { key: "features", props: { machine, receivedAt } }),
        SettingsSection(h, {
          title: "Agent",
          children: [
            AgentUpdate(h, { key: "update", props: { fleet, machine } }),
            actions !== null &&
              SettingsRow(h, { title: "What the hub can do", description: actions }),
            SettingsRow(h, {
              title: "Pair again",
              description:
                "For when the hub has a new address, or after you reinstall its system. The machine keeps its name, settings and history.",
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
      .class("details-page @container mx-auto max-w-7xl space-y-5", clearsAppHeader)
      .children(
        MachineHeader(h, {
          key: "header",
          props: { machine },
          onEmit: () => requestRemoval,
        }),
        h.div.class("border-b border-line").children(
          PageTabs(h, {
            label: "Machine",
            tabs: tabs.map(({ tab: name, label }) => ({
              label,
              href: AppRoute.Machine.href({
                params: { machineId },
                search: name === undefined ? charted : { ...charted, tab: name },
              }),
              current: tab === name,
              ...(name === "repos" && { total: described.repositories.total }),
            })),
          }),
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
