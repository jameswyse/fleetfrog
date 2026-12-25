import { Schema } from "effect";
import { Query } from "effect/ui";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";

import type { AsyncResult } from "effect/reactivity";

export class ReadClients extends Query.Service<ReadClients>()("Projects/clients", {
  args: { owner: Schema.String },
  success: Schema.Array(ClientGrant),
  error: ClientError,
  ...pushed,
  reactivityKeys: () => ["clients"],
  idleTimeToLive: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) =>
      OwnerClient.use((api) => api.request(owner, (client) => client("ListGrants", {}))),
    ),
  );
}

export type ClientNames = ReadonlyMap<string, string>;

export const clientNames = (
  clients: AsyncResult.AsyncResult<ReadonlyArray<ClientGrant>, ClientError>,
): ClientNames =>
  new Map(
    (loadedValue(clients) ?? []).flatMap(({ id, label }) => (label === null ? [] : [[id, label]])),
  );
