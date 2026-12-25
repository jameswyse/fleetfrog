import { Schema } from "effect";
import { Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { SessionVersion } from "@fleetfrog/protocol/domain/sessionVersion";

export class ReadSessionVersions extends Query.Service<ReadSessionVersions>()(
  "web/ReadSessionVersions",
  {
    args: { owner: Schema.String },
    success: Schema.Array(SessionVersion),
    error: ClientError,
    ...pushed,
  },
) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) =>
      OwnerClient.use((api) => api.request(owner, (client) => client("SessionVersions", {}))),
    ),
  );
}
