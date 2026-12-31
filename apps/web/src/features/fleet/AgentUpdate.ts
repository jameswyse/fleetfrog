import { Cause, Effect, Result, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ArrowUpRight, Download } from "lucide";

import { Hub, requestError } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { SettingsRow } from "#/ui/SettingsSection.ts";
import {
  agentUpdateAvailable,
  agentsToUpdate,
  canUpdateAgent,
  replaceByHand,
  replacedByHand,
  updateRefusal,
  willRetryUpdate,
} from "@fleetfrog/protocol/domain/agentUpdate";
import { buildName } from "@fleetfrog/protocol/domain/buildName";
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
            .write((client) => client.UpdateAgent({ machineId }), { task: "update the agent" })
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

                const [first] = failures;

                if (
                  first?._tag === "AgentNotUpdatable" &&
                  first.pendingRelease !== undefined &&
                  failures.every(
                    (error) =>
                      error._tag === "AgentNotUpdatable" &&
                      error.pendingRelease === first.pendingRelease,
                  )
                ) {
                  return yield* first;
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

export interface AgentUpdateNote {
  readonly state:
    | "updating"
    | "missing"
    | "retrying"
    | "failed"
    | "waiting"
    | "available"
    | "blocked";
  readonly label: string;
  readonly tone: "changes" | "sync" | "danger";
}

export function describeAgentUpdate(
  machine: Machine,
  { hubVersion, automation }: Pick<Fleet, "hubVersion" | "automation">,
): AgentUpdateNote | null {
  const { update } = machine;

  if (update?._tag === "Missing") {
    return { state: "missing", label: "Agent hasn't come back", tone: "danger" };
  }

  if (!agentUpdateAvailable(machine, hubVersion)) {
    return null;
  }

  if (update?._tag === "Updating") {
    return { state: "updating", label: "Updating agent", tone: "sync" };
  }

  if (updateRefusal(machine) !== null) {
    return { state: "blocked", label: "Agent out of date", tone: "changes" };
  }

  if (update?._tag === "Failed") {
    return willRetryUpdate(update, automation)
      ? { state: "retrying", label: "Agent update will be retried", tone: "changes" }
      : { state: "failed", label: "Agent update failed", tone: "danger" };
  }

  if (!canUpdateAgent(machine, hubVersion)) {
    return { state: "blocked", label: "Agent out of date", tone: "changes" };
  }

  return automation.updateAgents
    ? { state: "waiting", label: "Agent waiting to update", tone: "sync" }
    : { state: "available", label: "Agent out of date", tone: "changes" };
}

function describeVersion(machine: Machine, { hubVersion, automation }: Fleet) {
  const agent = buildName(machine.info.agentVersion, machine.info.agentCommit);
  const { update } = machine;
  const refusal = updateRefusal(machine);

  if (update?._tag === "Updating") {
    return `Installing ${update.version}. The agent restarts on it and reconnects.`;
  }

  if (update?._tag === "Missing") {
    const check =
      machine.info.platform === "windows"
        ? "Check that the PC is on, then point at the frog near its clock to see whether the agent is running."
        : "Check that the machine is on, then run fleetfrog status on it.";

    return `The agent hasn't come back since it started updating to ${update.version}. ${check}`;
  }

  if (refusal !== null) {
    if (update?._tag === "Failed" && update.rolledBack) {
      return `Couldn't update to ${update.version}. ${update.message} ${refusal}`;
    }

    return `Runs ${agent}, older than the hub's ${hubVersion}. ${refusal}`;
  }

  if (update?._tag === "Failed") {
    const next = willRetryUpdate(update, automation) ? " FleetFrog will try again soon." : "";

    return `Couldn't update to ${update.version}. ${update.message}${next}`;
  }

  if (machine.connection._tag === "Offline") {
    return `Runs ${agent}, older than the hub's ${hubVersion}. It can update once the machine is online.`;
  }

  return automation.updateAgents
    ? `Runs ${agent}. FleetFrog will update it to ${hubVersion} when its turn comes.`
    : `Runs ${agent}. The hub runs ${hubVersion}, which the agent should match.`;
}

export const agentsUpdate = notice("update-agents");

export const updateEveryAgent = (fleet: Fleet) =>
  UpdateAgents.make({ machineIds: agentsToUpdate(fleet).map((machine) => machine.id) });

export const AgentUpdate = Html.component({
  name: "AgentUpdate",
  props: Schema.Struct({ fleet: Fleet, machine: Machine }),
  model: Schema.Struct({ pending: Schema.Boolean }),
  message: AgentUpdateMessage,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ pending: false }),
    update: {
      RequestedUpdate: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true })
              .send(ToastProvider, agentsUpdate.cleared)
              .run(UpdateAgent.make({ machineId: $.props.machine.id })),
      SucceededUpdateAgent: ($) => $.evolve({ pending: false }),
      FailedUpdateAgent: ($, { message }) =>
        $.evolve({ pending: false }).send(ToastProvider, agentsUpdate.failed(message)),
    },
    view: (h, model) => {
      const { fleet, machine } = h.props;
      const { hubVersion } = fleet;
      const { update } = machine;
      const note = describeAgentUpdate(machine, fleet);

      if (replacedByHand(machine, hubVersion)) {
        return SettingsRow(h, {
          title: "Agent version",
          description: `Runs ${buildName(machine.info.agentVersion, machine.info.agentCommit)}. The hub runs ${hubVersion}. ${replaceByHand(machine)}`,
        });
      }

      if (note === null) {
        return h.text("");
      }

      const updating = model.pending || update?._tag === "Updating";

      return SettingsRow(h, {
        title: "Update agent",
        description: h.span
          .attr("role", "status")
          .class(note.tone === "danger" ? "text-danger" : "")
          .children(describeVersion(machine, fleet)),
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
            updating
              ? "Updating…"
              : update?._tag === "Failed"
                ? "Try again"
                : `Update to ${hubVersion}`,
          ),
        ),
      });
    },
  })
  .pipe(Component.provide(UpdateAgent.layer));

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
              .send(ToastProvider, agentsUpdate.cleared)
              .run(updateEveryAgent($.props.fleet)),
      SucceededUpdateAgents: ($) => $.evolve({ pending: false }),
      FailedUpdateAgents: ($, { message }) =>
        $.evolve({ pending: false }).send(ToastProvider, agentsUpdate.failed(message)),
    },
    view: (h, model) => {
      const updatable = agentsToUpdate(h.props.fleet).length;

      return updatable === 0
        ? h.text("")
        : Button(h, {
            className: "shrink-0 max-lg:px-2.5 max-md:min-h-11 max-md:min-w-11",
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
