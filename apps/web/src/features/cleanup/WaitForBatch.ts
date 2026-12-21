import { Cause, Effect, Option, Schema, Stream } from "effect";
import { Command, UiSchema } from "effect/ui";

import { describeCause } from "#/rpc/dashboardClient.ts";
import { Hub } from "#/rpc/Hub.ts";
import { BatchDetail, BatchId } from "@fleetfrog/protocol/domain/activity";

export const batchUpdates = {
  FinishedBatch: { detail: BatchDetail },
  LostBatch: { batchId: BatchId, message: Schema.String },
};

const Update = UiSchema.TaggedEnum(batchUpdates);

export class WaitForBatch extends Command.Service<WaitForBatch>()("web/WaitForBatch", {
  args: { batchId: BatchId },
  success: Update,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ batchId }) =>
          hub
            .watch((client) =>
              client.WatchBatch({ batchId }).pipe(
                Stream.filter(({ batch }) => batch.finishedAt !== null),
                Stream.map((detail) => Update.FinishedBatch({ detail })),
                Stream.catch((error) =>
                  error._tag === "RpcClientError"
                    ? Stream.empty
                    : Stream.make(
                        Update.LostBatch({ batchId, message: describeCause(Cause.fail(error)) }),
                      ),
                ),
              ),
            )
            .pipe(
              Stream.runHead,
              Effect.map(
                Option.getOrElse(() =>
                  Update.LostBatch({ batchId, message: "The connection closed." }),
                ),
              ),
            ),
    ),
  );
}
