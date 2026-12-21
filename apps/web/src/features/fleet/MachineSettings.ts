import { Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { currentSnapshot, settingsFleet, waitingForHub } from "../settings/settingsFleet.ts";
import { MachineActions } from "./MachineActions.ts";
import { MachineConfiguration } from "./MachineConfiguration.ts";
import { StatusPanel } from "./StatusPanel.ts";
import { SystemPanel } from "./SystemPanel.ts";

const Message = UiSchema.TaggedEnum({ RemovedMachine: {} });

export const MachineSettings = Html.component({
  name: "MachineSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Machine"]) }),
  model: Schema.Null,
  message: Message,
  queries: { fleet: settingsFleet },
}).make({
  init: () => null,
  update: { RemovedMachine: ($) => $.run(Command.asNoop(Router.push(AppRoute, AppRoute.Fleet()))) },
  view: (h) => {
    const parents = [{ label: "Fleet", href: AppRoute.Fleet.href() }];
    const snapshot = currentSnapshot(h.queries.fleet);

    const machine = snapshot?.fleet.machines.find(
      ({ id }) => id === h.props.route.params.machineId,
    );

    if (!snapshot || !machine) {
      return SidebarPage(h, {
        title: "Machine",
        parents,
        content: [
          !snapshot
            ? waitingForHub(h)
            : h.div
                .class("py-16 text-center text-sm")
                .children(
                  h.p.class("font-medium").children("This machine isn't paired"),
                  h.p.class("mt-1 text-ink-muted").children("It may have been removed."),
                  h.a
                    .attr("href", AppRoute.Fleet.href())
                    .class("mt-4 inline-block text-accent-text hover:underline")
                    .children("See all machines"),
                ),
        ],
      });
    }

    const { fleet, receivedAt } = snapshot;

    return SidebarPage(h, {
      title: machineLabel(machine),
      parents,
      action: h.p
        .class("flex items-center gap-2 font-mono text-[13px] text-ink-muted")
        .children(
          h.span(machine.info.hostname),
          h.span.attr("aria-hidden", "true").children("·"),
          h.span("agent " + machine.info.agentVersion),
        ),
      aside: h.div
        .class("space-y-6")
        .children(StatusPanel(h, { fleet, machine }), SystemPanel(h, { machine })),
      content: [
        MachineConfiguration(h, {
          key: "config-" + machine.id,
          props: { fleet, machine, receivedAt },
        }),
        MachineActions(h, {
          key: "actions-" + machine.id,
          props: { fleet, machine },
          onEmit: () => Message.RemovedMachine(),
        }),
      ],
    });
  },
});
