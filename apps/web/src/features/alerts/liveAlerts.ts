import { Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { ActiveAlert } from "@fleetfrog/protocol/domain/alert";

export class LiveAlerts extends Query.StreamService<LiveAlerts>()("web/LiveAlerts", {
  args: {},
  success: Schema.Array(ActiveAlert),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        hub
          .watch((client) => client.WatchAlerts())
          .pipe(
            Stream.mapAccum(
              (): ReadonlyArray<ActiveAlert> => [],
              (earlier, watched) => {
                const latest = watched._tag === "Ready" ? watched.value : earlier;

                return [latest, [latest]];
              },
            ),
          ),
    ),
  );
}

export const alertsQuery = { query: LiveAlerts, args: () => ({}) };

type LoadedAlerts = AsyncResult.AsyncResult<ReadonlyArray<ActiveAlert>, unknown>;

export const currentAlerts = (result: LoadedAlerts) =>
  AsyncResult.isSuccess(result) ? result.value.filter(({ dismissed }) => !dismissed) : [];
