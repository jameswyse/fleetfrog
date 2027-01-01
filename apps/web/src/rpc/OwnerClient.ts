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
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { LibraryItemMissing, LibraryVersionMissing } from "@fleetfrog/protocol/library/libraryItem";

import { clientFailure, type ClientFailure } from "./clientFailure.ts";
import { runWrite, type WriteOptions } from "./runWrite.ts";
import { SessionService } from "./SessionService.ts";

import type { RpcClientError } from "effect/rpc";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { ProjectCommand } from "@fleetfrog/protocol/projects";

import type { WriteProblem } from "./lateFailures.ts";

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

export function connection(client: Client, checkSession: Effect.Effect<void>) {
  const request = Effect.fn("OwnerClient.call")(
    <A>(
      call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>,
      lifetime: "standard" | "page" = "standard",
    ) =>
      (lifetime === "page" ? call(client) : Effect.timeout(call(client), "15 seconds")).pipe(
        Effect.mapError(connectionError),
        Effect.tapErrorTag("Denied", () => checkSession),
      ),
  );

  return {
    request,
    save: ({ _tag, ...payload }: ProjectCommand) => request((rpc) => rpc(_tag, payload)),
    arrange: ({ _tag, ...payload }: DirectoryChange) => request((rpc) => rpc(_tag, payload)),
  };
}

const refusals = {
  Denied: "You don't have access to this. Sign in again.",
  Invalid: "The hub didn't accept it.",
  Conflict: "It was changed or removed in the meantime.",
} satisfies Record<Exclude<typeof ClientFailure.Type, "Unavailable">, string>;

function describeProblem(error: ClientError): WriteProblem {
  const failure = clientFailure(error);

  return failure === "Unavailable"
    ? { _tag: "Unconfirmed" }
    : { _tag: "Refused", reason: refusals[failure] };
}

export type OwnerConnection = ReturnType<typeof connection>;

export const makeOwnerClient = Effect.fnUntraced(function* (
  lookup: (owner: string) => Effect.Effect<OwnerConnection, never, Scope.Scope>,
) {
  const scope = yield* Effect.scope;
  const clients = yield* ScopedCache.make({ capacity: 1, lookup });
  const inFlight = yield* SubscriptionRef.make(0);

  const request = Effect.fn("OwnerClient.request")(<A>(
    owner: string,
    call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>,
    lifetime: "standard" | "page" = "standard",
  ) => {
    const run = ScopedCache.get(clients, owner).pipe(
      Effect.flatMap((client) => client.request(call, lifetime)),
    );

    if (lifetime === "page") {
      return run;
    }

    return Effect.acquireUseRelease(
      SubscriptionRef.update(inFlight, (count) => count + 1),
      () => run,
      () => SubscriptionRef.update(inFlight, (count) => count - 1),
    );
  });

  const persist = <A, E extends ClientError | { readonly error: ClientError }>(
    operation: Effect.Effect<A, E>,
    options?: WriteOptions,
  ) =>
    runWrite(
      scope,
      operation,
      (error) => describeProblem("error" in error ? error.error : error),
      options,
    );

  const writeQueued = <A>(
    owner: string,
    operation: (connect: Effect.Effect<OwnerConnection>) => Effect.Effect<A, ClientError>,
  ) => persist(operation(ScopedCache.get(clients, owner)));

  const write = Effect.fn("OwnerClient.write")(function* <
    A,
    E extends ClientError | { readonly error: ClientError },
  >(owner: string, call: (client: OwnerConnection) => Effect.Effect<A, E>, options?: WriteOptions) {
    const client = yield* ScopedCache.get(clients, owner);

    return yield* persist(call(client), options);
  });

  return {
    request,
    write,
    writeQueued,
    idle: SubscriptionRef.changes(inFlight).pipe(
      Stream.debounce("50 millis"),
      Stream.filter((count) => count === 0),
      Stream.runHead,
      Effect.asVoid,
    ),
  };
});

export class OwnerClient extends Context.Service<
  OwnerClient,
  Effect.Success<ReturnType<typeof makeOwnerClient>>
>()("web/OwnerClient") {
  static readonly layer = Layer.effect(
    this,
    Effect.flatMap(SessionService, (session) =>
      makeOwnerClient((owner) =>
        makeClient({
          url: "",
          headers: { [iconHeader]: iconVersion, "x-fleetfrog-owner": owner },
        }).pipe(Effect.map((client) => connection(client, session.refresh()))),
      ),
    ),
  );
}
