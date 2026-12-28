import { Effect } from "effect";
import { Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { PastAlerts, PastAlertsQuery } from "@fleetfrog/protocol/domain/alert";

export class LivePastAlerts extends Query.StreamService<LivePastAlerts>()("web/LivePastAlerts", {
  args: PastAlertsQuery.fields,
  success: watchResult(PastAlerts),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (query) => hub.watch((client) => client.WatchPastAlerts(query))),
  );
}
