import { Schema } from "effect";
import { Command, Router } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentSnapshot, fleetQuery } from "#/rpc/fleetQuery.ts";
import { MachineKindIcon } from "#/ui/Icon.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { Machine, machineKind, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { MachineActions, RemovalEvent } from "./MachineActions.ts";
import { MachineConfiguration } from "./MachineConfiguration.ts";
import { StatusPanel } from "./StatusPanel.ts";
import { SystemPanel } from "./SystemPanel.ts";

export const MachineSettings = Html.component({
  name: "MachineSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Machine"]) }),
  model: Schema.Struct({ pending: Schema.NullOr(Machine) }),
  restore: false,
  message: RemovalEvent,
  queries: { fleet: fleetQuery },
}).make({
  init: () => ({ pending: null }),
  update: {
    ConfirmedRemoval: ($, { machine }) => $.evolve({ pending: machine }),
    CancelledRemoval: ($) => $.evolve({ pending: null }),
    RemovedMachine: ($) =>
      $.evolve({ pending: null }).run(Command.asNoop(Router.push(AppRoute, AppRoute.Fleet()))),
  },
  view: (h, model) => {
    const snapshot = currentSnapshot(h.queries.fleet);

    const { machineId } = h.props.route.params;

    const machine =
      snapshot?.fleet.machines.find(({ id }) => id === machineId) ??
      (model.pending?.id === machineId ? model.pending : null);

    if (!snapshot || !machine) {
      return !snapshot
        ? waitingForHub(h)
        : h.div
            .class("py-16 text-center")
            .children(
              h.h2
                .attrs({ tabindex: "-1", autofocus: "" })
                .class("text-xl font-semibold tracking-tight")
                .children("This machine isn't paired"),
              h.p.class("mt-1 text-ink-muted").children("It may have been removed."),
            );
    }

    const { fleet, receivedAt } = snapshot;

    return h.div.class("space-y-6").children(
      h.div
        .class("flex items-center gap-3")
        .children(
          h.div
            .class(
              "grid size-12 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent-text",
            )
            .children(MachineKindIcon(h, machineKind(machine), "size-7")),
          h.div.children(
            h.h2
              .attrs({ tabindex: "-1", autofocus: "" })
              .class("text-xl font-semibold tracking-tight sm:text-2xl")
              .children(machineLabel(machine)),
            h.p
              .class("text-ink-muted")
              .children(machine.info.hostname, " · agent ", machine.info.agentVersion),
          ),
        ),
      h.div.class("flex flex-col gap-8 xl:flex-row xl:items-start").children(
        h.div.class("min-w-0 space-y-8 xl:flex-1").children(
          MachineConfiguration(h, {
            key: "config-" + machine.id,
            props: { fleet, machine, receivedAt },
          }),
          MachineActions(h, {
            key: "actions-" + machine.id,
            props: { fleet, machine },
            onEmit: (event) => event,
          }),
        ),
        h.aside
          .class("space-y-6 xl:w-96 xl:shrink-0")
          .children(StatusPanel(h, { fleet, machine }), SystemPanel(h, { machine })),
      ),
    );
  },
});
