import { type Cause, Context, Effect, Layer, Schema, ScopedCache, Stream } from "effect";

import { makeClient, type Client } from "@fleetfrog/protocol/dashboard/clientApi";
import {
  Conflict,
  Denied,
  EditRejection,
  InvalidSelection,
  ProjectsUnavailable,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";

import type { RpcClientError } from "effect/rpc";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

class ConnectionFailed extends Schema.TaggedError<ConnectionFailed>()("ConnectionFailed", {}) {}

export const ClientError = Schema.Union([
  Denied,
  Conflict,
  EditRejection,
  InvalidSelection,
  ProjectsUnavailable,
  StorageUnavailable,
  ConnectionFailed,
]);
export type ClientError = typeof ClientError.Type;

function connectionError<E extends ClientError>(
  error: E | RpcClientError.RpcClientError | Cause.TimeoutError,
) {
  return error._tag === "TimeoutError" || error._tag === "RpcClientError"
    ? new ConnectionFailed()
    : error;
}

const makeOwnerClient = Effect.gen(function* () {
  const clients = yield* ScopedCache.make({
    capacity: 1,
    lookup: (owner: string) => makeClient({ url: "", headers: { "x-fleetfrog-owner": owner } }),
  });

  const request = Effect.fn("OwnerClient.request")(
    <A, E extends ClientError | RpcClientError.RpcClientError>(
      owner: string,
      call: (client: Client) => Effect.Effect<A, E>,
    ) =>
      ScopedCache.get(clients, owner).pipe(
        Effect.flatMap(call),
        Effect.timeout("15 seconds"),
        Effect.mapError(connectionError),
      ),
  );

  return {
    request,
    watch: (owner: string) =>
      Stream.unwrap(
        Effect.map(ScopedCache.get(clients, owner), (client) => client("WatchProjects", {})),
      ).pipe(Stream.mapError(connectionError), Stream.withSpan("OwnerClient.watch")),
    save: Effect.fn("OwnerClient.save")((owner: string, { _tag, ...payload }: ProjectCommand) =>
      request(owner, (client) => client(_tag, payload)),
    ),
    arrange: Effect.fn("OwnerClient.arrange")(
      (owner: string, { _tag, ...payload }: DirectoryChange) =>
        request(owner, (client) => client(_tag, payload)),
    ),
  };
});

export class OwnerClient extends Context.Service<
  OwnerClient,
  Effect.Success<typeof makeOwnerClient>
>()("web/OwnerClient") {
  static readonly layer = Layer.effect(this, makeOwnerClient);
}
