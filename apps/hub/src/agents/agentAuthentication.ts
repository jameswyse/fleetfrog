import { Effect, Layer, Option } from "effect";
import { Headers } from "effect/http";

import { AgentAuthentication, CurrentMachine, Unauthorised } from "@fleetfrog/protocol/agent/rpcs";

import { MachineStore } from "../machines/machineStore.ts";
import { hashAgentToken } from "../pairing/agentTokens.ts";
import { redactStorageErrors } from "../persistence/rpcErrors.ts";

const bearerPrefix = "Bearer ";

const unauthorised = Effect.annotateCurrentSpan("fleetfrog.outcome", "Denied").pipe(
  Effect.andThen(Effect.fail(new Unauthorised())),
);

export const AgentAuthenticationLive = Layer.effect(AgentAuthentication)(
  Effect.gen(function* () {
    const machines = yield* MachineStore;

    return (effect, { headers }) =>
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
      }).pipe(redactStorageErrors);
  }),
);
