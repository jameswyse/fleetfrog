import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { PairingRpcs } from "@fleetfrog/protocol/pairing/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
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

    return {
      Pair: ({ code, info, suggestedRoots }) =>
        Effect.gen(function* () {
          const { owner } = yield* offers.redeem(code);

          const machineId = MachineId.make(randomUUID());
          const { token, tokenHash } = issueAgentToken();

          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* machines.create({
                id: machineId,
                tokenHash,
                info,
                discoveryRoots: suggestedRoots,
                pairedAt: yield* DateTime.now,
                owner,
              });

              yield* audit.record(
                {
                  _tag: "MachinePaired",
                  machineId,
                  machineName: machineLabel({ customName: null, info }),
                },
                owner === null ? null : yield* audit.person(owner),
              );
            }),
          );
          yield* feed.invalidate;
          yield* Effect.logInfo("Paired machine").pipe(Effect.annotateLogs({ machineId }));

          return { machineId, token };
        }).pipe(rpcStorage),
    };
  }),
);
