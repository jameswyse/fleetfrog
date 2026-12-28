import { Effect, type Semaphore } from "effect";

import { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { InspectionRequests } from "./inspectionRequests.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export interface InspectedCheckout {
  readonly machineId: MachineId;
  readonly path: string;
  readonly worktree: string | null;
  readonly localOnly?: boolean;
}

export const inspectCheckout = Effect.gen(function* () {
  const checkouts = yield* CheckoutStore;
  const inspections = yield* InspectionRequests;

  return Effect.fnUntraced(function* (selection: InspectedCheckout) {
    const { machineId, path, worktree } = selection;
    const entries = yield* checkouts.onMachine(machineId);

    if (entries.get(path)?.unavailable || (worktree && entries.get(worktree)?.unavailable)) {
      return InspectionResult.cases.Failed.make({
        message:
          "The checkout is unavailable. Reconnect the drive or check that the agent can still read the folder.",
      });
    }

    return yield* inspections.inspect(selection);
  });
});

export const inspectInBackground = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const inspect = yield* inspectCheckout;

  return (
    checkout: InspectedCheckout,
    finish: (result: InspectionResult) => Effect.Effect<unknown>,
    limit?: Semaphore.Semaphore,
  ) =>
    (limit ? limit.withPermits(1)(inspect(checkout)) : inspect(checkout)).pipe(
      Effect.catch((error) =>
        logStorageFailure(error).pipe(
          Effect.as(
            InspectionResult.cases.Failed.make({
              message: "The hub couldn't access its data. Try again.",
            }),
          ),
        ),
      ),
      Effect.flatMap(finish),
      Effect.forkIn(scope),
    );
});
