import { Effect, Schema, Stream } from "effect";
import { Query } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { LibraryStorageUsage } from "@fleetfrog/protocol/dashboard/rpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { LibraryUsage } from "@fleetfrog/protocol/library/libraryItem";

import type { DashboardClient, DashboardError } from "#/rpc/dashboardClient.ts";

class UsageUnread extends Schema.TaggedError<UsageUnread, { readonly brand: unique symbol }>()(
  "UsageUnread",
  { cause: Schema.Defect() },
) {}

function read<A>(request: (client: DashboardClient) => Effect.Effect<A, DashboardError>) {
  return Hub.use((hub) =>
    hub
      .watch((client) => Stream.fromEffect(request(client)))
      .pipe(
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
        Effect.flatMap((result) =>
          result._tag === "Ready" ? Effect.succeed(result.value) : Effect.fail(result.message),
        ),
        Effect.mapError((cause) => new UsageUnread({ cause })),
      ),
  );
}

export class ReadUsage extends Query.Service<ReadUsage>()("LibrarySettings/usage", {
  args: {},
  success: LibraryUsage,
  reactivityKeys: () => ["librarySettings"],
  error: UsageUnread,
  staleTime: "30 seconds",
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer(() => read((client) => client.ReadLibraryUsage()));
}

export class ReadStorage extends Query.Service<ReadStorage>()("LibrarySettings/storage", {
  args: { userId: UserId },
  success: LibraryStorageUsage,
  staleTime: 0,
  error: UsageUnread,
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer((args) => read((client) => client.ReadLibraryStorage(args)));
}
