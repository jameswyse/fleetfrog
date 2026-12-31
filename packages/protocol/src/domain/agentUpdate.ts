import { Schema } from "effect";

import { supports } from "./agentFeature.ts";
import { Count } from "./count.ts";

import type { AutomationSettings } from "./automation.ts";
import type { Connection } from "./fleet.ts";
import type { MachineInfo } from "./machine.ts";

interface UpdatableMachine {
  readonly waitingForRelease?: true;
  readonly info: Pick<MachineInfo, "agentVersion" | "supports">;
  readonly connection: Connection;
  readonly update: AgentUpdate | null;
}

export const AgentUpdate = Schema.TaggedUnion({
  Updating: { version: Schema.String, failures: Count, since: Schema.DateTimeUtc },
  Missing: { version: Schema.String, failures: Count },
  Failed: {
    version: Schema.String,
    failures: Count,
    message: Schema.String,
    rolledBack: Schema.optionalKey(Schema.Boolean),
    at: Schema.DateTimeUtc,
  },
});
export type AgentUpdate = typeof AgentUpdate.Type;

function versionNumbers(version: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);

  return match === null ? [0, 0, 0] : match.slice(1).map(Number);
}

export function compareVersions(left: string, right: string): number {
  const leftNumbers = versionNumbers(left);
  const rightNumbers = versionNumbers(right);
  const index = leftNumbers.findIndex((number, position) => number !== rightNumbers[position]);

  return index === -1 ? 0 : (leftNumbers[index] ?? 0) - (rightNumbers[index] ?? 0);
}

function olderThanHub({ info }: Pick<UpdatableMachine, "info">, hubVersion: string) {
  return compareVersions(info.agentVersion, hubVersion) < 0;
}

export function agentBehindHub(
  machine: Pick<UpdatableMachine, "info">,
  hubVersion: string,
): boolean {
  return supports(machine, "updates") && olderThanHub(machine, hubVersion);
}

export function agentUpdateAvailable(
  machine: Pick<UpdatableMachine, "info" | "waitingForRelease">,
  hubVersion: string,
): boolean {
  return !machine.waitingForRelease && agentBehindHub(machine, hubVersion);
}

export function replaceByHand({ info }: { readonly info: Pick<MachineInfo, "platform"> }) {
  return info.platform === "windows"
    ? "This agent can't update itself. Choose Pair again in the PC's settings, then run the new command on the PC."
    : "This agent can't update itself. On the machine, stop the agent, replace it with a newer build and start it again.";
}

export function replacedByHand(
  machine: Pick<UpdatableMachine, "info">,
  hubVersion: string,
): boolean {
  return !supports(machine, "updates") && olderThanHub(machine, hubVersion);
}

export function canUpdateAgent(machine: UpdatableMachine, hubVersion: string): boolean {
  return (
    agentUpdateAvailable(machine, hubVersion) &&
    machine.connection._tag === "Online" &&
    machine.connection.capabilities.updatesItself &&
    machine.connection.capabilities.allowedTiers.includes("update") &&
    machine.update?._tag !== "Updating"
  );
}

export function agentsToUpdate<M extends UpdatableMachine>({
  machines,
  hubVersion,
}: {
  readonly machines: ReadonlyArray<M>;
  readonly hubVersion: string;
}): ReadonlyArray<M> {
  return machines.filter(
    (machine) => canUpdateAgent(machine, hubVersion) && machine.update?.version !== hubVersion,
  );
}

export function updateRefusal({ connection }: Pick<UpdatableMachine, "connection">): string | null {
  if (connection._tag === "Offline") {
    return null;
  }

  if (!connection.capabilities.updatesItself) {
    return "It was built from source, so it can't update itself. Pull the hub's revision on the machine and rebuild it.";
  }

  if (!connection.capabilities.policyReadable) {
    return "Repair the policy on this machine before updating the agent.";
  }

  return connection.capabilities.allowedTiers.includes("update")
    ? null
    : "The machine's owner hasn't allowed updates from the hub. Run fleetfrog update on the machine. Afterwards, run fleetfrog agent allow update to let the hub install future updates.";
}

const automaticAttempts = 3;

export function willRetryUpdate(
  update: AgentUpdate | null,
  { updateAgents }: AutomationSettings,
): boolean {
  return (
    updateAgents &&
    update?._tag === "Failed" &&
    !update.rolledBack &&
    update.failures < automaticAttempts
  );
}
