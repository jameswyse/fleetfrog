import { Cause, Effect, Result, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowUpRight } from "lucide";

import { Hub, requestError } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Chip } from "#/ui/Chip.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { agentBehindHub, canUpdateAgent } from "@fleetfrog/protocol/domain/agentUpdate";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { SettingsRow } from "../settings/SettingsSection.ts";

const AgentUpdateMessage = UiSchema.TaggedEnum({
  RequestedUpdate: {},
  SucceededUpdateAgent: {},
  FailedUpdateAgent: { message: Schema.String },
});

class UpdateAgent extends Command.Service<UpdateAgent>()("web/UpdateAgent", {
  args: { machineId: MachineId },
  success: AgentUpdateMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId }) =>
          hub
            .write((client) => client.UpdateAgent({ machineId }))
            .pipe(
              Effect.match({
                onSuccess: () => AgentUpdateMessage.SucceededUpdateAgent(),
                onFailure: (error) =>
                  AgentUpdateMessage.FailedUpdateAgent({
                    message:
                      error._tag === "HubRequestUnconfirmed"
                        ? error.message
                        : "Couldn't start the update. " + error.message,
                  }),
              }),
            ),
    ),
  );
}

export const UpdateAllAgentsMessage = UiSchema.TaggedEnum({
  RequestedUpdateAll: {},
  SucceededUpdateAgents: {},
  FailedUpdateAgents: { message: Schema.String },
});

export class UpdateAgents extends Command.Service<UpdateAgents>()("web/UpdateAgents", {
  args: { machineIds: Schema.Array(MachineId) },
  success: UpdateAllAgentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineIds }) =>
          hub
            .write((client) =>
              Effect.gen(function* () {
                const results = yield* Effect.forEach(
                  machineIds,
                  (machineId) => Effect.result(client.UpdateAgent({ machineId })),
                  { concurrency: 8 },
                );

                const failures = results.filter(Result.isFailure).map((result) => result.failure);

                const uncertain = failures.find(
                  (error) => requestError(Cause.fail(error))._tag === "HubRequestUnconfirmed",
                );

                if (uncertain) {
                  return yield* Effect.fail(uncertain);
                }

                return failures.length;
              }),
            )
            .pipe(
              Effect.match({
                onSuccess: (count) =>
                  count === 0
                    ? UpdateAllAgentsMessage.SucceededUpdateAgents()
                    : UpdateAllAgentsMessage.FailedUpdateAgents({
                        message: `Couldn't start ${plural(count, "update", "updates")}. Open the machine to try again.`,
                      }),
                onFailure: ({ message }) => UpdateAllAgentsMessage.FailedUpdateAgents({ message }),
              }),
            ),
    ),
  );
}

function changelogUrl(hubVersion: string) {
  return `https://github.com/jameswyse/fleetfrog/blob/v${hubVersion}/apps/agent/CHANGELOG.md`;
}

function describeVersion(machine: Machine, hubVersion: string) {
  const { agentVersion } = machine.info;
  const { update } = machine;

  if (update?._tag === "Updating") {
    return `Installing ${update.version}. The agent restarts on it and reconnects.`;
  }

  if (machine.connection._tag === "Offline") {
    return `Runs ${agentVersion}, older than the hub's ${hubVersion}. It can update once the machine is online.`;
  }

  if (!machine.connection.capabilities.updatesItself) {
    return `Runs ${agentVersion}, older than the hub's ${hubVersion}. This agent can't update itself. Run the install command on the machine, or pull and rebuild the agent if it runs from source.`;
  }

  if (!machine.connection.capabilities.allowedTiers.includes("update")) {
    return `Runs ${agentVersion}, older than the hub's ${hubVersion}. The machine's owner hasn't allowed updates from the hub. Run fleetfrog update on the machine, or fleetfrog allow update to let the hub update it.`;
  }

  return `Runs ${agentVersion}. The hub runs ${hubVersion}, which the agent should match.`;
}

const updatableMachines = (fleet: Fleet) =>
  fleet.machines.filter((machine) => canUpdateAgent(machine, fleet.hubVersion));

export const AgentUpdate = Html.component({
  name: "AgentUpdate",
  props: Schema.Struct({ fleet: Fleet, machine: Machine }),
  model: Schema.Struct({ pending: Schema.Boolean, error: Schema.String }),
  message: AgentUpdateMessage,
  restore: false,
})
  .make({
    init: () => ({ pending: false, error: "" }),
    update: {
      RequestedUpdate: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true }).run(UpdateAgent.make({ machineId: $.props.machine.id })),
      SucceededUpdateAgent: ($) => $.evolve({ pending: false, error: "" }),
      FailedUpdateAgent: ($, { message }) => $.evolve({ pending: false, error: message }),
    },
    view: (h, model) => {
      const { fleet, machine } = h.props;
      const { hubVersion } = fleet;
      const { update } = machine;
      const failure = update?._tag === "Failed" ? update : null;

      if (!agentBehindHub(machine, hubVersion)) {
        return h.text("");
      }

      const updating = model.pending || update?._tag === "Updating";

      const message =
        model.error !== ""
          ? model.error
          : failure === null
            ? null
            : `Couldn't update to ${failure.version}. ${failure.message}`;

      return SettingsRow(h, {
        title: "Update agent",
        description: describeVersion(machine, hubVersion),
        control: h.div.class("flex items-center gap-4").children(
          h.a
            .attrs({
              href: changelogUrl(hubVersion),
              target: "_blank",
              rel: "noreferrer",
            })
            .class(
              "inline-flex items-center gap-0.5 text-sm text-accent-text underline-offset-2 hover:underline",
            )
            .children(
              "What's new",
              Icon(h, ArrowUpRight, "size-3.5"),
              h.span.class("sr-only").children(" (opens in a new tab)"),
            ),
          Button(h, {
            tone: "primary",
            disabled: model.pending || !canUpdateAgent(machine, hubVersion),
            onPress: AgentUpdateMessage.RequestedUpdate(),
          }).children(
            updating ? "Updating…" : failure === null ? `Update to ${hubVersion}` : "Try again",
          ),
        ),
        ...(message !== null && {
          children: [h.p.attr("role", "status").class("text-sm text-danger").children(message)],
        }),
      });
    },
  })
  .pipe(Component.provide(UpdateAgent.layer));

export function describeAgentUpdate(machine: Machine, hubVersion: string) {
  if (!agentBehindHub(machine, hubVersion)) {
    return null;
  }

  if (machine.update === null) {
    return { label: "Agent update available", tone: "changes" } as const;
  }

  return machine.update._tag === "Updating"
    ? ({ label: "Updating agent", tone: "sync" } as const)
    : ({ label: "Agent update failed", tone: "danger" } as const);
}

export function AgentUpdateChip<M>(
  h: Html.H<M>,
  { fleet, machine }: { readonly fleet: Fleet; readonly machine: Machine },
) {
  const update = describeAgentUpdate(machine, fleet.hubVersion);

  return update && Chip(h, update.tone).children(update.label);
}

export const UpdateAllAgents = Html.component({
  name: "UpdateAllAgents",
  props: Schema.Struct({ fleet: Fleet }),
  model: Schema.Struct({ pending: Schema.Boolean, error: Schema.String }),
  message: UpdateAllAgentsMessage,
  restore: false,
})
  .make({
    init: () => ({ pending: false, error: "" }),
    update: {
      RequestedUpdateAll: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true }).run(
              UpdateAgents.make({
                machineIds: updatableMachines($.props.fleet).map((machine) => machine.id),
              }),
            ),
      SucceededUpdateAgents: ($) => $.evolve({ pending: false, error: "" }),
      FailedUpdateAgents: ($, { message }) =>
        $.evolve({
          pending: false,
          error: message,
        }),
    },
    view: (h, model) => {
      const { fleet } = h.props;
      const updatable = updatableMachines(fleet);

      if (updatable.length === 0 && model.error === "") {
        return h.text("");
      }

      return h.div.class("flex items-center gap-3").children(
        model.error !== "" &&
          h.p.attr("role", "status").class("text-sm text-danger").children(model.error),
        updatable.length > 0 &&
          Button(h, {
            disabled: model.pending,
            onPress: UpdateAllAgentsMessage.RequestedUpdateAll(),
          }).children(
            model.pending
              ? "Updating…"
              : `Update ${plural(updatable.length, "agent", "agents")} to ${fleet.hubVersion}`,
          ),
      );
    },
  })
  .pipe(Component.provide(UpdateAgents.layer));
