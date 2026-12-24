import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { BoatStatus } from "@fleetfrog/protocol/domain/boat";

export class LiveBoat extends Query.StreamService<LiveBoat>()("web/LiveBoat", {
  args: {},
  success: watchResult(Schema.NullOr(BoatStatus)),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchBoat())),
  );
}
