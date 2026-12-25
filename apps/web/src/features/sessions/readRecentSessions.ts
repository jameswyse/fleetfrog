import { Schema } from "effect";
import { Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { ProjectId, SessionList } from "@fleetfrog/protocol/domain/history";

export class ReadRecentSessions extends Query.Service<ReadRecentSessions>()("Sessions/recent", {
  args: { owner: Schema.String, project: ProjectId },
  success: SessionList.fields.sessions,
  error: ClientError,
  ...pushed,
  reactivityKeys: () => ["sessions"],
  idleTimeToLive: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, project }) =>
      OwnerClient.use((api) =>
        api.request(owner, (client) => client("RecentSessions", { project })),
      ),
    ),
  );
}
