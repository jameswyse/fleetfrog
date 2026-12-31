import { ActionOutcome, SkipReason, actionTiers } from "./action.ts";

import type { ActionKind, Tier } from "./action.ts";
import type { Machine } from "./fleet.ts";

export function machineAllows({ connection }: Pick<Machine, "connection">, tier: Tier): boolean {
  return connection._tag === "Online" && connection.capabilities.allowedTiers.includes(tier);
}

export function actionBlocker(
  machine: Machine,
  kind: ActionKind,
  tier: Tier = actionTiers[kind],
): ActionOutcome | null {
  if (
    !machine.features.repositories &&
    (kind !== "Purge" || machine.allowsRepositories === false)
  ) {
    return ActionOutcome.cases.Skipped.make({ reason: SkipReason.cases.RepositoriesOff.make({}) });
  }

  if (machine.connection._tag === "Offline") {
    return ActionOutcome.cases.MachineOffline.make({});
  }

  const { capabilities } = machine.connection;

  if (!capabilities.allowedTiers.includes(tier)) {
    return ActionOutcome.cases.Skipped.make({ reason: SkipReason.cases.NotAllowed.make({ tier }) });
  }

  if (kind === "DeleteArchive" && !capabilities.deletesArchives) {
    return ActionOutcome.cases.Failed.make({ message: "Update the agent to delete saved copies." });
  }

  if (
    (kind === "DeleteArchive" || kind === "ShareArchive" || kind === "RestoreArchive") &&
    !capabilities.sharedArchive
  ) {
    return ActionOutcome.cases.Failed.make({
      message: "Mount the shared archive and restart the agent.",
    });
  }

  return kind === "FastForward" && capabilities.fastForwardsBranches !== true
    ? ActionOutcome.cases.Failed.make({
        message: "Update the agent before fast-forwarding a parked branch.",
      })
    : null;
}
