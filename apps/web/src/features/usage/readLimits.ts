import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { AccountLimits } from "@fleetfrog/protocol/domain/limits";

export class ReadLimits extends Query.Service<ReadLimits>()("web/ReadLimits", {
  args: { owner: Schema.String },
  success: Schema.Array(AccountLimits),
  error: ClientError,
  staleTime: 0,
  refetchInterval: "1 minute",
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(({ owner }) => api.request(owner, (client) => client("Limits", {}))),
    ),
  );
}
