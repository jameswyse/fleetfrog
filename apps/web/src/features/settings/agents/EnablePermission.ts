import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import {
  AgentPermission,
  allowsPermission,
  consequences,
  permissionNames,
  quotedPermission,
} from "@fleetfrog/protocol/domain/agentSettings";
import { distinguishingPrefix } from "@fleetfrog/protocol/domain/distinguishingPrefix";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { focusReview } from "./focusReview.ts";

const Message = UiSchema.TaggedEnum({
  Requested: { revision: Schema.String },
  Cancelled: {},
  Submitted: { revision: Schema.String },
  Finished: { problem: Schema.NullOr(Schema.String) },
});

class Enable extends Command.Service<Enable>()("web/EnablePermission", {
  args: { machineId: MachineId, revision: Schema.String, tier: AgentPermission },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, revision, tier }) =>
          hub
            .write(
              (client) =>
                client.ManageAgent({
                  machineId,
                  revision,
                  operation: { _tag: "Permission", tier, allow: true },
                }),
              { task: "turn on " + quotedPermission(tier) },
            )
            .pipe(
              Effect.match({
                onFailure: (error) => Message.Finished({ problem: error.message }),
                onSuccess: (result) => Message.Finished({ problem: result.problem }),
              }),
            ),
    ),
  );
}

export function permissionTarget(machine: Machine, machines: readonly Machine[]) {
  const name = machineLabel(machine);

  const hint = distinguishingPrefix(
    machine.id,
    machines.filter((m) => machineLabel(m) === name),
  );

  return hint ? { ...machine, customName: name + " (" + hint + ")" } : machine;
}

export function managed(machine: Machine) {
  return (
    machine.connection._tag === "Online" &&
    machine.connection.capabilities.settings !== undefined &&
    machine.connection.capabilities.allowedTiers.includes("management")
  );
}

export const EnablePermission = Html.component({
  name: "EnablePermission",
  props: Schema.Struct({
    machine: Machine,
    tier: AgentPermission,
    row: Schema.optionalKey(Schema.Boolean),
    short: Schema.optionalKey(Schema.Struct({ off: Schema.String, consequence: Schema.String })),
  }),
  model: Schema.Struct({
    review: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: { fleet: fleetQuery },
})
  .make({
    init: () => ({ review: null, problem: null }),
    update: {
      Requested: ($, { revision }) => $.evolve({ review: revision, problem: null }),
      Cancelled: ($) => $.evolve({ review: null, problem: null }),
      Submitted: ($, { revision }) =>
        $.run(Enable.make({ machineId: $.props.machine.id, tier: $.props.tier, revision })),
      Finished: ($, { problem }) => $.evolve({ review: null, problem }),
    },
    view: (h, { review, problem }) => {
      const { tier, short } = h.props;

      const machine = permissionTarget(
        h.props.machine,
        currentFleet(h.queries.fleet)?.machines ?? [],
      );

      const caps = machine.connection._tag === "Online" ? machine.connection.capabilities : null;
      const revision = caps?.settings?.revision;

      if (!revision || allowsPermission(caps, tier) || !managed(machine)) {
        return h.text("");
      }

      const direct =
        tier === "containers" &&
        !caps.allowedTiers.includes("container-control") &&
        !caps.allowedTiers.includes("container-cleanup");

      const label = "Turn on " + quotedPermission(tier) + " on " + machineLabel(machine);

      const request = direct ? Message.Submitted({ revision }) : Message.Requested({ revision });

      const start = h.props.row
        ? h.div
            .class("flex min-h-11 items-center justify-between gap-2")
            .children(
              h.div
                .class("min-w-0")
                .children(
                  h.span
                    .class("font-medium")
                    .children(MachineLabel(h, { key: "enable", machine, layout: "cell" })),
                  short && h.p.class("text-ink-muted").children(short.off),
                ),
              h.button
                .class("min-h-11 shrink-0 font-medium text-accent-text hover:underline")
                .attr("aria-label", label)
                .disabled(h.isRunning(Enable))
                .on("click", request)
                .children("Turn on"),
            )
        : Button(h, {
            tone: "primary",
            className: "max-w-full whitespace-normal wrap-anywhere",
            disabled: h.isRunning(Enable),
            onPress: request,
          }).children(label);

      return h.div.class("space-y-2", !h.props.row && "py-2").children(
        problem && h.p.attr("role", "alert").class("text-danger").children(problem),
        review === null
          ? start
          : h.div
              .key("review")
              .onMount(focusReview())
              .class("space-y-2")
              .children(
                h.strong.children(
                  short
                    ? `${permissionNames[tier]} on ${machineLabel(machine)}?`
                    : "Turn on " + quotedPermission(tier) + " on " + machineLabel(machine) + "?",
                ),
                h.p.children(
                  review === revision
                    ? (short?.consequence ?? consequences[tier])
                    : "The settings changed. Review this change again.",
                ),
                h.div.class("flex gap-2").children(
                  Button(h, { onPress: Message.Cancelled() }).children("Cancel"),
                  Button(h, {
                    tone: "primary",
                    disabled: h.isRunning(Enable) || revision !== review,
                    onPress: Message.Submitted({ revision: review }),
                  }).children("Turn on"),
                ),
              ),
      );
    },
  })
  .pipe(Component.provide(Enable.layer));
