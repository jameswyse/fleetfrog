import { type Cause, Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Query, UiSchema } from "effect/ui";

import { Hub, HubRequestError } from "#/rpc/Hub.ts";
import {
  ChosenT3Changes,
  T3MachineResult,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";

export class ReadT3Plan extends Query.Service<ReadT3Plan>()("T3Projects/plan", {
  success: T3ProjectsPlan,
  error: HubRequestError,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(() =>
    Hub.use((hub) =>
      hub.request((client) =>
        client.PlanT3Projects(undefined, { headers: { [iconHeader]: iconVersion } }),
      ),
    ),
  );
}

export const readPlanAgain = Command.make("T3Projects/readAgain", {}, () =>
  ReadT3Plan.invalidate().pipe(Effect.as(Component.noop)),
);

export const syncProgress = { Reported: { result: T3MachineResult }, Finished: {} };
const SyncProgress = UiSchema.TaggedEnum(syncProgress);
type SyncProgress = typeof SyncProgress.Type;

export class SyncToT3Code extends Command.Service<SyncToT3Code>()("T3Projects/update", {
  args: { changes: Schema.NonEmptyArray(ChosenT3Changes) },
  success: SyncProgress,
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ changes }) =>
          Stream.callback<SyncProgress>((queue: Queue.Queue<SyncProgress, Cause.Done>) =>
            hub
              .write(
                (client) =>
                  client
                    .UpdateT3Projects({ changes })
                    .pipe(
                      Stream.runForEach((result) =>
                        Queue.offer(queue, SyncProgress.Reported({ result })),
                      ),
                    ),
                { task: "sync to T3 Code" },
              )
              .pipe(
                Effect.ignore,
                Effect.andThen(Queue.offer(queue, SyncProgress.Finished())),
                Effect.andThen(Queue.end(queue)),
              ),
          ),
    ),
  );
}
