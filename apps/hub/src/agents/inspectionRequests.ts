import { Context, Duration, Effect, Layer } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import { AgentSessions } from "./agentSessions.ts";
import { makeAgentQueries } from "./makeAgentQueries.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

function failed(message: string) {
  return InspectionResult.cases.Failed.make({ message });
}

export class InspectionRequests extends Context.Service<
  InspectionRequests,
  {
    readonly inspect: (request: {
      readonly machineId: MachineId;
      readonly path: string;
      readonly worktree: string | null;
      readonly localOnly?: boolean;
    }) => Effect.Effect<InspectionResult>;
    readonly answer: (answer: {
      readonly machineId: MachineId;
      readonly requestId: string;
      readonly result: InspectionResult;
    }) => Effect.Effect<void>;
  }
>()("fleetfrog/InspectionRequests") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sessions = yield* AgentSessions;

      const queries = makeAgentQueries<InspectionResult>({
        timeout: Duration.minutes(3),
        unanswered: failed,
      });

      return {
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
