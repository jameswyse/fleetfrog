import { Context, Duration, Effect, Layer } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { type BorrowingClones, InspectionResult } from "@fleetfrog/protocol/domain/trash";

import { AgentSessions } from "./agentSessions.ts";
import { makeAgentQueries } from "./makeAgentQueries.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { SharedInspection } from "@fleetfrog/protocol/domain/sharedArchive";

function failed(message: string) {
  return InspectionResult.cases.Failed.make({ message });
}

export class InspectionRequests extends Context.Service<
  InspectionRequests,
  {
    readonly shared: (
      machineId: MachineId,
      path: string,
    ) => Effect.Effect<SharedInspection | Extract<InspectionResult, { _tag: "Failed" }>>;
    readonly borrowingClones: (
      machineId: MachineId,
      path: string,
    ) => Effect.Effect<BorrowingClones["clones"] | null>;
    readonly inspect: (request: {
      readonly machineId: MachineId;
      readonly path: string;
      readonly worktree: string | null;
      readonly localOnly?: boolean;
    }) => Effect.Effect<InspectionResult>;
    readonly answer: (answer: {
      readonly machineId: MachineId;
      readonly requestId: string;
      readonly result: InspectionResult | SharedInspection | BorrowingClones;
    }) => Effect.Effect<void>;
  }
>()("fleetfrog/InspectionRequests") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sessions = yield* AgentSessions;

      const queries = makeAgentQueries<InspectionResult | SharedInspection | BorrowingClones>({
        timeout: Duration.minutes(3),
        unanswered: failed,
      });

      return {
        shared: Effect.fn("InspectionRequests.shared")(function* (machineId, path) {
          const result = yield* queries.ask(machineId, (requestId) =>
            sessions.send(
              machineId,
              HubCommand.cases.Inspect.make({
                requestId,
                path,
                worktree: null,
                sharedArchive: true,
                localOnly: true,
              }),
            ),
          );

          if (
            result._tag === "Failed" ||
            (result._tag === "SharedArchive" && (result.review === null) === (path === ""))
          ) {
            return result;
          }

          return failed("Update the agent and check the shared archive again.");
        }),
        borrowingClones: Effect.fn("InspectionRequests.borrowingClones")(
          function* (machineId, path) {
            const result = yield* queries.ask(machineId, (requestId) =>
              sessions.send(
                machineId,
                HubCommand.cases.Inspect.make({
                  requestId,
                  path,
                  worktree: null,
                  borrowingClones: true,
                }),
              ),
            );

            return result._tag === "BorrowingClones" && result.clones.total > 0
              ? result.clones
              : null;
          },
        ),
        inspect: Effect.fn("InspectionRequests.inspect")(function* ({
          machineId,
          path,
          worktree,
          localOnly,
        }) {
          const result = yield* queries.ask(machineId, (requestId) =>
            sessions.send(
              machineId,
              HubCommand.cases.Inspect.make({
                requestId,
                path,
                worktree,
                ...(localOnly && { localOnly }),
              }),
            ),
          );

          if (
            result._tag === "SharedArchive" ||
            result._tag === "BorrowingClones" ||
            (result._tag === "Inspected" && worktree !== null) ||
            (result._tag === "WorktreeInspected" && result.inspection.path !== worktree)
          ) {
            return failed("The inspection did not match the requested path. Try again.");
          }

          return result;
        }),
        answer: Effect.fn("InspectionRequests.answer")(({ machineId, requestId, result }) =>
          queries.answer({ machineId, requestId, value: result }),
        ),
      };
    }),
  );
}
