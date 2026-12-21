import { Cause, Effect, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import { describeCause, type DashboardError } from "#/rpc/dashboardClient.ts";
import { Hub } from "#/rpc/Hub.ts";
import {
  ActivityFilter,
  ActivityPage,
  BatchDetail,
  BatchId,
} from "@fleetfrog/protocol/domain/activity";

const Failed = Schema.TaggedStruct("Failed", { message: Schema.String });

const result = <A extends Schema.Top>(value: A) =>
  Schema.Union([Failed, Schema.TaggedStruct("Ready", { value })]);

function updates<A>(stream: Stream.Stream<A, DashboardError>) {
  return stream.pipe(
    Stream.map((value) => ({ _tag: "Ready" as const, value })),
    Stream.catch((error) =>
      error._tag === "RpcClientError"
        ? Stream.empty
        : Stream.make(Failed.make({ message: describeCause(Cause.fail(error)) })),
    ),
  );
}

export class LiveActivity extends Query.StreamService<LiveActivity>()("web/LiveActivity", {
  args: { filter: ActivityFilter, limit: Schema.Int },
  success: result(ActivityPage),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) => hub.watch((client) => updates(client.WatchActivity(input))),
    ),
  );
}

export class LiveBatch extends Query.StreamService<LiveBatch>()("web/LiveBatch", {
  args: { batchId: BatchId },
  success: result(BatchDetail),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (input) => hub.watch((client) => updates(client.WatchBatch(input)))),
  );
}
