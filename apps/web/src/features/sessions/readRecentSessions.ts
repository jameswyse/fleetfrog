import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { ProjectId, SessionList } from "@fleetfrog/protocol/domain/history";

import { sessionRefreshInterval } from "./sessionRefreshInterval.ts";

export class ReadRecentSessions extends Query.Service<ReadRecentSessions>()("Sessions/recent", {
  args: { owner: Schema.String, project: ProjectId },
  success: SessionList.fields.sessions,
  error: ClientError,
  staleTime: "30 seconds",
  refetchInterval: (result) =>
    AsyncResult.isSuccess(result) ? sessionRefreshInterval(result.value) : "30 seconds",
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
