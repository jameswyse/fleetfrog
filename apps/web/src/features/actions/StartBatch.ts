import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { Hub, HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { notice } from "#/ui/notice.ts";
import { BatchId, BatchRequest } from "@fleetfrog/protocol/domain/activity";

import { describeTask } from "./actionCopy.ts";

const BatchError = Schema.Union([HubRequestFailed, HubRequestUnconfirmed]);

export class StartBatch extends Command.Service<StartBatch>()("web/StartBatch", {
  args: { request: BatchRequest },
  success: BatchId,
  error: BatchError,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ request }) =>
          hub
            .startBatch(request, describeTask(request))
            .pipe(
              Effect.tapError((error) =>
                Effect.logWarning(
                  error._tag === "HubRequestFailed"
                    ? "The batch request failed."
                    : "The hub didn't confirm the batch.",
                ),
              ),
            ),
    ),
  );
}

export const batchResults = {
  Started: { batchId: BatchId },
  FailedToConfirm: { error: BatchError },
};

export const actionStart = notice("action-start");

export const failedToStart = (task: string, error: typeof BatchError.Type) =>
  actionStart.failed(
    error._tag === "HubRequestUnconfirmed" ? error.message : `Couldn't ${task}. ${error.message}`,
  );

const Result = UiSchema.TaggedEnum(batchResults);

export function startBatch(request: BatchRequest) {
  return StartBatch.make({ request }).pipe(
    Command.match({
      onSuccess: (batchId) => Result.Started({ batchId }),
      onFailure: (error) => Result.FailedToConfirm({ error }),
    }),
  );
}
