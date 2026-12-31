import { Schema } from "effect";
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, currentSnapshot, fleetQuery, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

import { UsageSummary } from "../usage/UsageSummary.ts";
import { AgentUpdate } from "./AgentUpdate.ts";
import { CodingAgents } from "./CodingAgents.ts";
import { describeMachine } from "./fleetView.ts";
import { MachineActivity } from "./MachineActivity.ts";
import { MachineConfiguration } from "./MachineConfiguration.ts";
import { MachineDisks } from "./MachineDisks.ts";
import { MachineDiskUse } from "./MachineDiskUse.ts";
import { MachineFacts } from "./MachineFacts.ts";
import { MachineFeatures } from "./MachineFeatures.ts";
import { MachineHeader } from "./MachineHeader.ts";
import { MachineNotices } from "./MachineNotices.ts";
import { MachinePerformance } from "./MachinePerformance.ts";
import { MachineProjects } from "./MachineProjects.ts";
import { MachineRepositories } from "./MachineRepositories.ts";
import { MachineRequest } from "./machineRequests.ts";
import { ActionsText } from "./MachineStatus.ts";
import { allows, machineTabs, shownTab } from "./machineTabs.ts";
import { SendFiles } from "./SendFiles.ts";
import { unpairedMachine } from "./unpairedMachine.ts";

const Message = UiSchema.TaggedEnum({
  Requested: { request: MachineRequest },
  ComparedVersions: {},
});

export const MachinePage = Html.component({
  name: "MachinePage",
  props: Schema.Struct({
    route: AppRoute.subset(["Machine"]),
    owner: Schema.NullOr(Schema.String),
    rescanning: Schema.Boolean,
    removing: Schema.NullOr(Machine),
  }),
  model: Schema.Null,
  message: Message,
  events: MachineRequest,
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
  init: () => null,
  update: {
    Requested: ($, { request }) => $.emit(request),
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
  view: (h) => {
    const { route, owner, rescanning, removing } = h.props;
    const { machineId } = route.params;
    const details = currentSnapshot(h.queries.details);
    const snapshot = currentSnapshot(h.queries.fleet);

    if (snapshot === null) {
      return waitingForHub(h, h.queries.fleet, "page", "Hub");
    }

    const { fleet, receivedAt } = snapshot;

    const machine =
      fleet.machines.find(({ id }) => id === machineId) ??
      (removing?.id === machineId ? removing : null);

    if (machine === null) {
      return unpairedMachine(h);
    }

    const { tab: requested, transfer, ...charted } = route.search;
    const { features } = machine;

    const visible = (tab: typeof requested) =>
      tab === "files"
        ? owner !== null &&
          ((requested === tab &&
            (transfer !== undefined || machine.connection._tag === "Offline")) ||
            shownTab(machine, tab) === tab)
        : shownTab(machine, tab) === tab;

    const tabs = machineTabs.filter(({ tab }) => visible(tab));
    const tab = visible(requested) ? requested : undefined;
    const described = describeMachine(snapshot, machine);
    const actions = ActionsText(h, { machine });

    const requestRemoval = Message.Requested({
      request: MachineRequest.RequestedRemoval({ machine }),
    });

    const content = {
      overview: () => [
        MachineNotices(h, described, {
          diskUnavailable: requested === "disk" && supports(machine, "disk-use"),
        }),
        MachinePerformance(h, { key: "performance", props: { route, machine } }),
        MachineDisks(h, { key: "disks", props: { machine } }),
        machine.connection._tag === "Online" &&
          machine.connection.capabilities.policyReadable &&
          machine.connection.capabilities.allowedTiers.includes("containers") &&
          h.div
            .class(
              "flex flex-wrap items-center gap-x-2 rounded-xl border border-line bg-surface px-4 py-2 text-sm max-xs:px-2",
            )
            .children(
              h.h2.class("font-semibold").children("Docker"),
              forwardLink(
                h,
                AppRoute.Containers.href({ search: { machine: machineId } }),
                "Open Containers",
              ),
            ),
        owner !== null &&
          (features.repositories || features.sessions) &&
          MachineProjects(h, { key: "projects", props: { owner, machineId } }),
        h.div.class("space-y-6 peer-aria-busy/projects:invisible").children(
          (features.sessions || supports(machine, "repositories")) &&
            MachineActivity(h, {
              key: "activity",
              props: { owner: features.sessions ? owner : null, machineId },
            }),
          owner !== null &&
            features.sessions &&
            UsageSummary(h, { key: "usage", props: { owner, route } }),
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
          ? waitingForHub(h, h.queries.details, "pane", "Repositories")
          : MachineRepositories(h, { fleet: details.fleet, machine }),
      ],
      disk: () => [
        details === null
          ? waitingForHub(h, h.queries.details, "pane", "Repositories")
          : MachineDiskUse(h, { key: "disk-use", props: { fleet: details.fleet, machine } }),
      ],
      files: () => [
        owner !== null &&
          SendFiles(h, {
            key: "files",
            props: { fleet, machine, owner, route },
          }),
      ],
      settings: () => [
        MachineConfiguration(h, {
          key: "configuration",
          props: { fleet, machine },
        }),
        MachineFeature.literals.some((feature) => supports(machine, feature)) &&
          MachineFeatures(h, { key: "features", props: { machine, receivedAt } }),
        SettingsSection(h, {
          title: "Agent",
          children: [
            AgentUpdate(h, { key: "update", props: { fleet, machine } }),
            owner !== null &&
              supports(machine, "files") &&
              machine.connection._tag === "Online" &&
              shownTab(machine, "files") === undefined &&
              SettingsRow(h, {
                title: "File transfers",
                description: h.span.children(
                  h.code
                    .class("wrap-anywhere")
                    .children(
                      fleet.machines.some((m) => allows(m, "send") || allows(m, "receive"))
                        ? "fleetfrog agent files --join --receive --send <folder>"
                        : "fleetfrog agent files [--join] --receive --send <folder>",
                    ),
                  " With --join, paste your linking code when prompted.",
                ),
              }),
            actions !== null &&
              SettingsRow(h, {
                title: "What the hub can do",
                description: actions,
                control: h.a
                  .attr("href", AppRoute.AgentSettings.href({ search: { machine: machineId } }))
                  .class("text-accent-text hover:underline")
                  .children("Agent permissions"),
              }),
            SettingsRow(h, {
              title: "Pair again",
              description: "Keeps this machine’s name, settings and history.",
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
      .class(
        "machine-page details-page @container mx-auto max-w-repositories space-y-5 max-md:space-y-3",
        clearsAppHeader,
      )
      .children(
        MachineHeader(h, {
          key: "header",
          props: { machine, rescanning },
          onEmit: (request) => Message.Requested({ request }),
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
      );
  },
});
