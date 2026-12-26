import { Effect, Schema } from "effect";
import { Command, Component, Query } from "effect/ui";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { AccountLimits } from "@fleetfrog/protocol/domain/limits";

export class ReadLimits extends Query.Service<ReadLimits>()("web/ReadLimits", {
  args: { owner: Schema.String },
  success: Schema.Array(AccountLimits),
  error: ClientError,
  staleTime: 0,
  refetchInterval: (result) =>
    loadedValue(result)?.some(({ check }) => check === "reading") ? "2 seconds" : "1 minute",
  reactivityKeys: () => ["limits"],
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(({ owner }) => api.request(owner, (client) => client("Limits", {}))),
    ),
  );
}

export const readLimitsAgain = Command.make("web/ReadLimitsAgain", {}, () =>
  ReadLimits.invalidate().pipe(Effect.as(Component.noop)),
);

export class RefreshLimits extends Command.Service<RefreshLimits>()("web/RefreshLimits", {
  args: { owner: Schema.String },
  success: Schema.Struct({ asked: Schema.Boolean }),
  invalidates: ({ owner }) => [ReadLimits.entry({ owner })],
  optimistic: ({ owner }) => [
    ReadLimits.patch({ owner }, (accounts) =>
      accounts.map((account) => ({ ...account, check: "reading" as const })),
    ),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner }) =>
          api
            .write(
              owner,
              (connection) => connection.request((client) => client("RefreshLimits", {})),
              { whenLate: "ignore" },
            )
            .pipe(
              Effect.match({
                onSuccess: () => ({ asked: true }),
                onFailure: () => ({ asked: false }),
              }),
            ),
    ),
  );
}
