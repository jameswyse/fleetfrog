import { Effect, Layer, Option } from "effect";
import { Headers } from "effect/http";

import { AgentAuthentication, CurrentMachine, Unauthorised } from "@fleetfrog/protocol/agent/rpcs";

import { traceRequest } from "../hubTracing.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { hashAgentToken } from "../pairing/agentTokens.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";

const bearerPrefix = "Bearer ";

const unauthorised = Effect.annotateCurrentSpan("fleetfrog.outcome", "Denied").pipe(
  Effect.andThen(Effect.fail(new Unauthorised())),
);

export const AgentAuthenticationLive = Layer.effect(AgentAuthentication)(
  Effect.gen(function* () {
    const machines = yield* MachineStore;

    return (effect, { headers, rpc, remoteParentSpan }) =>
      Effect.gen(function* () {
        const token = Headers.get(headers, "authorization").pipe(
          Option.filter((value) => value.startsWith(bearerPrefix)),
          Option.map((value) => value.slice(bearerPrefix.length)),
        );

        if (Option.isNone(token)) {
          return yield* unauthorised;
        }

        const machineId = yield* machines.findIdByTokenHash(hashAgentToken(token.value));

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
