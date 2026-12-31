import { Context, Duration, Effect, Layer, Schema } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { type T3ProjectsReply, T3ProjectsRequest } from "@fleetfrog/protocol/domain/t3Projects";

import { AgentSessions } from "./agentSessions.ts";
import { makeAgentQueries } from "./makeAgentQueries.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const Unanswered = Schema.TaggedStruct("Unanswered", { message: Schema.String });

type Answer = T3ProjectsReply | typeof Unanswered.Type;

export class T3ProjectRequests extends Context.Service<
  T3ProjectRequests,
  {
    readonly ask: (machineId: MachineId, request: T3ProjectsRequest) => Effect.Effect<Answer>;
    readonly answer: (answer: {
      readonly machineId: MachineId;
      readonly requestId: string;
      readonly reply: T3ProjectsReply;
    }) => Effect.Effect<void>;
  }
>()("fleetfrog/T3ProjectRequests") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sessions = yield* AgentSessions;

      const queriesWithin = (timeout: Duration.Input) =>
        makeAgentQueries<Answer>({
          timeout,
          unanswered: (message) => Unanswered.make({ message }),
        });

      const reads = queriesWithin(Duration.minutes(3));
      const changes = queriesWithin(Duration.minutes(15));

      return {
        ask: Effect.fn("T3ProjectRequests.ask")((machineId, request) =>
          (T3ProjectsRequest.guards.Read(request) ? reads : changes).ask(machineId, (requestId) =>
            sessions.send(machineId, HubCommand.cases.T3Projects.make({ requestId, request })),
          ),
        ),
        answer: Effect.fn("T3ProjectRequests.answer")(({ machineId, requestId, reply }) => {
          const answer = { machineId, requestId, value: reply };

          return Effect.andThen(reads.answer(answer), changes.answer(answer));
        }),
      };
    }),
  );
}
