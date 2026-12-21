import { Cause, Effect, Schedule, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import { describeCause, type DashboardClient, type DashboardError } from "#/rpc/dashboardClient.ts";
import { Hub } from "#/rpc/Hub.ts";
import { AuthSettingsView, User } from "@fleetfrog/protocol/domain/user";

const failure = Schema.TaggedStruct("Failed", { message: Schema.String });
const ready = <A extends Schema.Top>(value: A) => Schema.TaggedStruct("Ready", { value });

function watchAccess<A>(
  hub: Hub["Service"],
  open: (client: DashboardClient) => Stream.Stream<A, DashboardError>,
) {
  return hub.watch((client) =>
    Stream.suspend(() => open(client)).pipe(
      Stream.map((value) => ({ _tag: "Ready" as const, value })),
      Stream.catch((error) =>
        error._tag === "RpcClientError" && error.reason._tag === "SocketCloseError"
          ? Stream.empty
          : Stream.make(failure.make({ message: describeCause(Cause.fail(error)) })),
      ),
      Stream.repeat(Schedule.spaced("2 seconds")),
    ),
  );
}

export class LiveUsers extends Query.StreamService<LiveUsers>()("web/LiveUsers", {
  args: {},
  success: Schema.Union([failure, ready(Schema.Array(User))]),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => watchAccess(hub, (client) => client.WatchUsers())),
  );
}
export class LiveAuth extends Query.StreamService<LiveAuth>()("web/LiveAuth", {
  args: {},
  success: Schema.Union([failure, ready(AuthSettingsView)]),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => watchAccess(hub, (client) => client.WatchAuthSettings())),
  );
}
