import {
  type Cause,
  type Scope,
  Context,
  Effect,
  Layer,
  Schema,
  ScopedCache,
  Stream,
  SubscriptionRef,
} from "effect";

import { makeClient, type Client } from "@fleetfrog/protocol/dashboard/clientApi";
import {
  Conflict,
  Denied,
  EditRejection,
  InvalidSelection,
  ProjectsUnavailable,
  SearchTimeout,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { LibraryItemMissing, LibraryVersionMissing } from "@fleetfrog/protocol/library/libraryItem";

import { runWrite } from "./runWrite.ts";

import type { RpcClientError } from "effect/rpc";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

class ConnectionFailed extends Schema.TaggedError<
  ConnectionFailed,
  { readonly brand: unique symbol }
>()("ConnectionFailed", {}) {}

export const ClientError = Schema.Union([
  Denied,
  Conflict,
  EditRejection,
  InvalidSelection,
  LibraryItemMissing,
  LibraryVersionMissing,
  ProjectsUnavailable,
  SearchTimeout,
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

function connection(client: Client) {
  const request = Effect.fn("OwnerClient.call")(
    <A>(call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>) =>
      call(client).pipe(Effect.timeout("15 seconds"), Effect.mapError(connectionError)),
  );

  return {
    request,
    watch: () =>
      client("WatchProjects", {}).pipe(
        Stream.mapError(connectionError),
        Stream.withSpan("OwnerClient.watch"),
      ),
    save: ({ _tag, ...payload }: ProjectCommand) => request((rpc) => rpc(_tag, payload)),
    arrange: ({ _tag, ...payload }: DirectoryChange) => request((rpc) => rpc(_tag, payload)),
  };
}

export type OwnerConnection = ReturnType<typeof connection>;

export const makeOwnerClient = Effect.fnUntraced(function* (
  lookup: (owner: string) => Effect.Effect<OwnerConnection, never, Scope.Scope>,
) {
  const scope = yield* Effect.scope;
  const clients = yield* ScopedCache.make({ capacity: 1, lookup });
  const inFlight = yield* SubscriptionRef.make(0);

  const request = Effect.fn("OwnerClient.request")(
    <A>(
      owner: string,
      call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>,
    ) =>
      Effect.acquireUseRelease(
        SubscriptionRef.update(inFlight, (count) => count + 1),
        () =>
          ScopedCache.get(clients, owner).pipe(Effect.flatMap((client) => client.request(call))),
        () => SubscriptionRef.update(inFlight, (count) => count - 1),
      ),
  );

  const write = Effect.fn("OwnerClient.write")(function* <A, E>(
    owner: string,
    call: (client: OwnerConnection) => Effect.Effect<A, E>,
  ) {
    const client = yield* ScopedCache.get(clients, owner);

    return yield* runWrite(scope, call(client));
  });

  return {
    request,
    write,
    idle: SubscriptionRef.changes(inFlight).pipe(
      Stream.debounce("50 millis"),
      Stream.filter((count) => count === 0),
      Stream.runHead,
      Effect.asVoid,
    ),
    watch: (owner: string) =>
      Stream.unwrap(Effect.map(ScopedCache.get(clients, owner), (client) => client.watch())),
  };
});

export class OwnerClient extends Context.Service<
  OwnerClient,
  Effect.Success<ReturnType<typeof makeOwnerClient>>
>()("web/OwnerClient") {
  static readonly layer = Layer.effect(
    this,
    makeOwnerClient((owner) =>
      makeClient({ url: "", headers: { "x-fleetfrog-owner": owner } }).pipe(Effect.map(connection)),
    ),
  );
}
