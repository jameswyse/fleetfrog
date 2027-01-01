import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { InvalidPairingCode, PairingRpcs } from "@fleetfrog/protocol/pairing/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { issueAgentToken } from "./agentTokens.ts";
import { PairingOffers } from "./pairingOffers.ts";

export const PairingHandlers = PairingRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const offers = yield* PairingOffers;
    const machines = yield* MachineStore;
    const feed = yield* FleetFeed;
    const audit = yield* AuditLog;
    const sessions = yield* AgentSessions;

    return {
      Pair: ({ code, info, suggestedRoots }) =>
        Effect.gen(function* () {
          const target = yield* offers.redeem(code);
          const { token, tokenHash } = issueAgentToken();
          const pairedAt = yield* DateTime.now;

          const machineId = target.machineId ?? MachineId.make(randomUUID());

          const features = yield* sql
            .withTransaction(
              Effect.gen(function* () {
                yield* target.kind === "KnownMachine"
                  ? machines.pairAgain({ machineId, tokenHash, info, pairedAt })
                  : machines.create({
                      id: machineId,
                      tokenHash,
                      info,
                      discoveryRoots: suggestedRoots,
                      pairedAt,
                      owner: target.createdBy,
                      ...target.settings,
                    });

                const machine = yield* machines.find(machineId);
                yield* audit.record(
                  {
                    _tag: "MachinePaired",
                    machineId,
                    machineName: machineLabel(machine),
                  },
                  target.createdBy === null ? null : yield* audit.person(target.createdBy),
                );

                return machine.chosenFeatures;
              }),
            )
            .pipe(Effect.catchTag("MachineNotFound", () => Effect.fail(new InvalidPairingCode())));

          yield* sessions.disconnect(machineId);
          yield* feed.invalidate;
          yield* Effect.logInfo("Paired machine").pipe(Effect.annotateLogs({ machineId }));

          return { machineId, token, features };
        }).pipe(rpcStorage),
    };
  }),
);
