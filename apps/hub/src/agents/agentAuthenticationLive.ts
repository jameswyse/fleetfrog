import { Effect, Layer, Option } from "effect";

import { AgentAuthentication, CurrentMachine, Unauthorised } from "@fleetfrog/protocol/agent/rpcs";

import { traceRequest } from "../hubTracing.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { sentTokenHash } from "../pairing/agentTokens.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";

const unauthorised = Effect.annotateCurrentSpan("fleetfrog.outcome", "Denied").pipe(
  Effect.andThen(Effect.fail(new Unauthorised())),
);

export const AgentAuthenticationLive = Layer.effect(AgentAuthentication)(
  Effect.gen(function* () {
    const machines = yield* MachineStore;

    return (effect, { headers, rpc, remoteParentSpan }) =>
      Effect.gen(function* () {
        const tokenHash = sentTokenHash(headers);

        if (Option.isNone(tokenHash)) {
          return yield* unauthorised;
        }

        const machineId = yield* machines.findIdByTokenHash(tokenHash.value);

        if (Option.isNone(machineId)) {
          return yield* unauthorised;
        }

        return yield* Effect.provideService(effect, CurrentMachine, { id: machineId.value });
      }).pipe(
        rpcStorage,
        Effect.annotateLogs({ rpc: rpc._tag }),
        traceRequest(rpc, remoteParentSpan),
      );
  }),
);
