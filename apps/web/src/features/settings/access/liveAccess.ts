import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { AuthSettingsView, User } from "@fleetfrog/protocol/domain/user";

export class LiveUsers extends Query.StreamService<LiveUsers>()("web/LiveUsers", {
  args: {},
  success: watchResult(Schema.Array(User)),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchUsers())),
  );
}
export class LiveAuth extends Query.StreamService<LiveAuth>()("web/LiveAuth", {
  args: {},
  success: watchResult(AuthSettingsView),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchAuthSettings())),
  );
}
