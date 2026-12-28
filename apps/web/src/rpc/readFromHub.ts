import { Effect, Schema, Stream } from "effect";

import { Hub } from "./Hub.ts";

import type { DashboardClient, DashboardError } from "./dashboardClient.ts";

export class HubUnread extends Schema.TaggedError<HubUnread, { readonly brand: unique symbol }>()(
  "HubUnread",
  { cause: Schema.Defect() },
) {}

export function readFromHub<A>(
  request: (client: DashboardClient) => Effect.Effect<A, DashboardError>,
) {
  return Hub.use((hub) =>
    hub
      .watch((client) => Stream.fromEffect(request(client)))
      .pipe(
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
        Effect.flatMap((result) =>
          result._tag === "Ready" ? Effect.succeed(result.value) : Effect.fail(result.message),
        ),
        Effect.mapError((cause) => new HubUnread({ cause })),
      ),
  );
}
