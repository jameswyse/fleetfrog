import { DateTime, Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { ActionsPeriod, ActionsResult } from "@fleetfrog/protocol/domain/actionsUsage";
import { daysIn, UsageRange } from "@fleetfrog/protocol/domain/preferences";

export class ReadActionsUsage extends Query.Service<ReadActionsUsage>()("web/ReadActionsUsage", {
  args: {
    owner: Schema.String,
    range: Schema.optionalKey(UsageRange),
    days: Schema.optionalKey(ActionsPeriod),
  },
  success: Schema.Struct({ today: Schema.String, result: ActionsResult }),
  error: ClientError,
  ...pushed,
}) {
  static readonly layer = this.toLayer(
    Effect.map(OwnerClient, (api) =>
      Effect.fnUntraced(function* ({ owner, range, days }) {
        const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
        const period = days ?? (range && daysIn(range, today));

        const result = yield* api
          .request(owner, (client) => client("ReadActionsUsage", period ? { period } : {}))
          .pipe(Effect.repeat({ while: (answer) => answer === "Loading" }));

        return { today, result };
      }),
    ),
  );
}
