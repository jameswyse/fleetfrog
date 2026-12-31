import { Context, Deferred, Duration, Effect, Layer, Schema, Stream } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { type T3ProjectsReply, T3ProjectsRequest } from "@fleetfrog/protocol/domain/t3Projects";

import { AgentSessions } from "./agentSessions.ts";
import { makeAgentQueries } from "./makeAgentQueries.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const Unanswered = Schema.TaggedStruct("Unanswered", { sent: Schema.Boolean });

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
          onTimeout: () => Unanswered.make({ sent: true }),
          unanswered: () => Unanswered.make({ sent: false }),
        });

      const reads = queriesWithin(Duration.minutes(3));
      const changes = queriesWithin(Duration.minutes(15));

      return {
        ask: Effect.fn("T3ProjectRequests.ask")(function* (machineId, request) {
          const queries = T3ProjectsRequest.guards.Read(request) ? reads : changes;
          const sentTo = yield* Deferred.make<string | null>();

          const answered = queries.ask(machineId, (requestId) =>
            sessions
              .send(machineId, HubCommand.cases.T3Projects.make({ requestId, request }))
              .pipe(Effect.tap((sessionId) => Deferred.succeed(sentTo, sessionId))),
          );

          const disconnected = Deferred.await(sentTo).pipe(
            Effect.flatMap((sessionId) =>
              sessionId === null
                ? Effect.never
                : sessions.changes.pipe(
                    Stream.takeUntil((online) => online.get(machineId)?.sessionId !== sessionId),
                    Stream.runDrain,
                  ),
            ),
            Effect.as(Unanswered.make({ sent: true })),
          );

          return yield* Effect.raceFirst(answered, disconnected);
        }),
        answer: Effect.fn("T3ProjectRequests.answer")(({ machineId, requestId, reply }) => {
          const answer = { machineId, requestId, value: reply };

          return Effect.andThen(reads.answer(answer), changes.answer(answer));
        }),
      };
    }),
  );
}
