import { Effect, Stream } from "effect";

import { ApprovalRpcs } from "@fleetfrog/protocol/dashboard/approvals";

import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { approvals } from "./approvals.ts";

export const ApprovalHandlers = ApprovalRpcs.toLayer(
  Effect.gen(function* () {
    const { approve, decline, watch } = yield* approvals;

    return {
      WatchApproval: ({ id }) => Stream.unwrap(watch(id)).pipe(streamStorage),
      Approve: (input) => approve(input).pipe(rpcStorage),
      Decline: (input) => decline(input).pipe(rpcStorage),
    };
  }),
);
