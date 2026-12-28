import { Query } from "effect/ui";

import { HubUnread, readFromHub } from "#/rpc/readFromHub.ts";
import { LibraryStorageUsage } from "@fleetfrog/protocol/dashboard/rpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { LibraryUsage } from "@fleetfrog/protocol/library/libraryItem";

export class ReadUsage extends Query.Service<ReadUsage>()("LibrarySettings/usage", {
  args: {},
  success: LibraryUsage,
  reactivityKeys: () => ["librarySettings"],
  error: HubUnread,
  staleTime: "30 seconds",
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer(() => readFromHub((client) => client.ReadLibraryUsage()));
}

export class ReadStorage extends Query.Service<ReadStorage>()("LibrarySettings/storage", {
  args: { userId: UserId },
  success: LibraryStorageUsage,
  staleTime: 0,
  error: HubUnread,
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer((args) =>
    readFromHub((client) => client.ReadLibraryStorage(args)),
  );
}
