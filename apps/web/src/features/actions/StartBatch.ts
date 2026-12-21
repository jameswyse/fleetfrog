import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { BatchId, BatchRequest } from "@fleetfrog/protocol/domain/activity";

export class StartBatch extends Command.Service<StartBatch>()("web/StartBatch", {
  args: { request: BatchRequest },
  success: BatchId,
  error: Schema.String,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ request }) =>
          hub
            .request((client) => client.StartBatch({ request }))
            .pipe(
              Effect.map(({ batchId }) => batchId),
              Effect.tapError(() => Effect.logWarning("The hub didn't confirm the batch.")),
              Effect.uninterruptible,
            ),
    ),
  );
}

export const batchResults = {
  Started: { batchId: BatchId },
  FailedToConfirm: { error: Schema.String },
};

const Result = UiSchema.TaggedEnum(batchResults);

export function startBatch(request: BatchRequest) {
  return StartBatch.make({ request }).pipe(
    Command.match({
      onSuccess: (batchId) => Result.Started({ batchId }),
      onFailure: (error) => Result.FailedToConfirm({ error }),
    }),
  );
}
