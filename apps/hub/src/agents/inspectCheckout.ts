import { Effect } from "effect";

import { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { InspectionRequests } from "./inspectionRequests.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export interface InspectedCheckout {
  readonly machineId: MachineId;
  readonly path: string;
  readonly worktree: string | null;
}

export const inspectCheckout = Effect.gen(function* () {
  const checkouts = yield* CheckoutStore;
  const inspections = yield* InspectionRequests;

  return Effect.fnUntraced(function* ({ machineId, path, worktree }: InspectedCheckout) {
    const entries = yield* checkouts.onMachine(machineId);

    if (entries.get(path)?.unavailable || (worktree && entries.get(worktree)?.unavailable)) {
      return InspectionResult.cases.Failed.make({
        message:
          "The checkout is unavailable. Reconnect the drive or check that the agent can still read the folder.",
      });
    }

    return yield* inspections.inspect({ machineId, path, worktree });
  });
});
