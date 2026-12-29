import { showUnseen } from "./untrustedText.ts";

import type { CleanupSelection } from "@fleetfrog/protocol/domain/containerCleanup";
import type { ContainerOutcome } from "@fleetfrog/protocol/domain/containerControl";

export const cleanupReport = ({ items }: CleanupSelection, result: ContainerOutcome | null) => {
  const names = items.map(({ name }) => showUnseen(name));
  const deleted = result?.changed.map(showUnseen) ?? [];
  const remaining = names.slice(deleted.length);

  const problem =
    result === null
      ? "FleetFrog couldn't confirm what changed. Check Docker before trying again."
      : result.problem;

  const unconfirmed = result === null ? remaining.length : (result.unconfirmed ?? 0);

  return {
    kind: items[0].kind,
    deleted,
    notDeleted: remaining.slice(unconfirmed),
    unknown: remaining.slice(0, unconfirmed),
    problem: problem === null ? null : showUnseen(problem),
  };
};
