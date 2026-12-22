import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { HistoryRpcs, CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { readLimits } from "../limits/machineLimits.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { selectedProjectsExist } from "../projects/projectAccess.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { readUsage } from "../usage/readUsage.ts";
import { lockHistory } from "./lockHistory.ts";
import {
  checkHistoryAccess,
  listReceipts,
  moveSession,
  permitHistory,
  purgeCount,
  purgeSession,
  collectionCounts,
} from "./manageHistory.ts";
import { readSession, readSessions, searchHistory } from "./readHistory.ts";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const denied = new Denied();

export const HistoryHandlers = HistoryRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* ProjectStore;
    const sql = yield* SqlClient.SqlClient;

    const read = <A, E>(
      run: (reader: {
        owner: UserId;
        projects: ProjectSelection;
      }) => Effect.Effect<A | null, E, SqlClient.SqlClient>,
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* CurrentCaller;
            const projects = yield* caller.history;
            yield* checkHistoryAccess();
            const result = yield* run({ owner: caller.owner, projects });

            if (result === null) {
              return yield* denied;
            }

            return result;
          }),
        )
        .pipe(rpcStorage);

    const manage = <A, E>(
      run: (owner: UserId) => Effect.Effect<A, E, SqlClient.SqlClient>,
      intent: "read" | "write" = "write",
    ) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const caller = yield* requireOwner;

            if (intent === "write") {
              yield* caller.write;
            }

            yield* checkHistoryAccess();

            return yield* run(caller.owner);
          }),
        )
        .pipe(rpcStorage);

    return HistoryRpcs.of({
      Sessions: (input) => read((reader) => readSessions(reader, { ...input, _tag: "Sessions" })),
      Usage: (input) => read((reader) => readUsage(reader, input)),
      Search: (input) => read((reader) => searchHistory(reader, { ...input, _tag: "Search" })),
      Session: (input) => read((reader) => readSession(reader, { ...input, _tag: "Session" })),
      Receipts: () => manage(listReceipts, "read"),
      PurgeCount: () => manage(purgeCount, "read"),
      CollectionCounts: () => manage(collectionCounts, "read"),
      Limits: () => manage(readLimits, "read"),
      Purge: (input) => manage((owner) => purgeSession(owner, { ...input, _tag: "Purge" })),
      Permit: (input) => manage((owner) => permitHistory(owner, { ...input, _tag: "Permit" })),
      Move: (input) =>
        Effect.gen(function* () {
          yield* requireOwner;
          yield* store.available;

          return yield* manage((owner) =>
            Effect.gen(function* () {
              yield* lockHistory(owner);

              if (!(yield* selectedProjectsExist(owner, [input.project]))) {
                return yield* denied;
              }

              return yield* moveSession(owner, { ...input, _tag: "Move" });
            }),
          );
        }),
    });
  }),
);
