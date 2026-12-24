import { Cause, Effect, Result, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ArrowUpRight, Download } from "lucide";

import { Hub, requestError } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { SettingsRow } from "#/ui/SettingsSection.ts";
import { agentBehindHub, canUpdateAgent } from "@fleetfrog/protocol/domain/agentUpdate";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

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
                  return yield* uncertain;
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
    return `Runs ${agentVersion}, older than the hub's ${hubVersion}. It was built from source, so it can't update itself. Pull the hub's revision on the machine and rebuild it.`;
  }

  if (!machine.connection.capabilities.allowedTiers.includes("update")) {
    return `Runs ${agentVersion}, older than the hub's ${hubVersion}. The machine's owner hasn't allowed updates from the hub. Run fleetfrog update on the machine, or fleetfrog allow update to let the hub update it.`;
  }

  return `Runs ${agentVersion}. The hub runs ${hubVersion}, which the agent should match.`;
}

const updateFailure = "update-agents";

export const clearUpdateFailure = { _tag: "RequestedClose", id: updateFailure } as const;

export const reportUpdateFailure = (message: string) =>
  ({
    _tag: "RequestedAdd",
    toast: { id: updateFailure, title: message, type: "error", timeout: 0 },
  }) as const;

export const updateEveryAgent = ({ machines, hubVersion }: Fleet) =>
  UpdateAgents.make({
    machineIds: machines
      .filter((machine) => canUpdateAgent(machine, hubVersion))
      .map((machine) => machine.id),
  });

export const AgentUpdate = Html.component({
  name: "AgentUpdate",
  props: Schema.Struct({ fleet: Fleet, machine: Machine }),
  model: Schema.Struct({ pending: Schema.Boolean, error: Schema.String }),
  message: AgentUpdateMessage,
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

  if (machine.update !== null) {
    return machine.update._tag === "Updating"
      ? ({ state: "updating", label: "Updating agent", tone: "sync" } as const)
      : ({ state: "failed", label: "Agent update failed", tone: "danger" } as const);
  }

  return {
    state: canUpdateAgent(machine, hubVersion) ? "available" : "blocked",
    label: "Agent out of date",
    tone: "changes",
  } as const;
}

export const UpdateAllAgents = Html.component({
  name: "UpdateAllAgents",
  props: Schema.Struct({ fleet: Fleet }),
  model: Schema.Struct({ pending: Schema.Boolean }),
  message: UpdateAllAgentsMessage,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ pending: false }),
    update: {
      RequestedUpdateAll: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true })
              .send(ToastProvider, clearUpdateFailure)
              .run(updateEveryAgent($.props.fleet)),
      SucceededUpdateAgents: ($) => $.evolve({ pending: false }),
      FailedUpdateAgents: ($, { message }) =>
        $.evolve({ pending: false }).send(ToastProvider, reportUpdateFailure(message)),
    },
    view: (h, model) => {
      const { machines, hubVersion } = h.props.fleet;
      const updatable = machines.filter((machine) => canUpdateAgent(machine, hubVersion)).length;

      return updatable === 0
        ? h.text("")
        : Button(h, {
            className: "shrink-0 max-lg:px-2.5",
            disabled: model.pending,
            onPress: UpdateAllAgentsMessage.RequestedUpdateAll(),
          }).children(
            Icon(h, Download),
            h.span
              .class("max-lg:sr-only")
              .children(model.pending ? "Updating…" : `Update ${plural(updatable, "agent")}`),
          );
    },
  })
  .pipe(Component.provide(UpdateAgents.layer));
