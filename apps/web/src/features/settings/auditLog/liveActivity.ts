import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import {
  ActivityFilter,
  ActivityPage,
  BatchDetail,
  BatchId,
} from "@fleetfrog/protocol/domain/activity";

export class LiveActivity extends Query.StreamService<LiveActivity>()("web/LiveActivity", {
  args: {
    filter: ActivityFilter,
    limit: Schema.Int,
    before: Schema.optionalKey(Schema.DateTimeUtc),
  },
  success: watchResult(ActivityPage),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (input) => hub.watch((client) => client.WatchActivity(input))),
  );
}

export class LiveBatch extends Query.StreamService<LiveBatch>()("web/LiveBatch", {
  args: { batchId: BatchId },
  success: watchResult(BatchDetail),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (input) => hub.watch((client) => client.WatchBatch(input))),
  );
}
