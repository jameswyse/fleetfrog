import { Effect, Schema, Stream } from "effect";

import { makeClient, type Client } from "@fleetfrog/protocol/dashboard/clientApi";

import type { Rpc, RpcGroup, RpcClientError } from "effect/rpc";

import type { ClientRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

export class ProjectError extends Schema.TaggedError<
  ProjectError,
  { readonly brand: unique symbol }
>()("ProjectError", {
  reason: Schema.Literals(["Denied", "Invalid", "Conflict", "Unavailable", "ProjectNotVisible"]),
}) {}

type ClientError = Rpc.ErrorExit<RpcGroup.Rpcs<typeof ClientRpcs>> | RpcClientError.RpcClientError;

function displayError(error: ClientError) {
  switch (error._tag) {
    case "Denied":
      return new ProjectError({ reason: "Denied" });
    case "InvalidSelection":
      return new ProjectError({ reason: "Invalid" });
    case "ProjectNotVisible":
      return new ProjectError({ reason: "ProjectNotVisible" });
    case "StorageUnavailable":
    case "ProjectsUnavailable":
    case "RpcClientError":
      return new ProjectError({ reason: "Unavailable" });
    case "ProjectMissing":
    case "LinkMissing":
    case "DuplicateLink":
    case "RevisionConflict":
    case "CommandIdReused":
    case "Conflict":
      return new ProjectError({ reason: "Conflict" });

    default: {
      const _exhaustive: never = error;

      return _exhaustive;
    }
  }
}

const connect = (owner: string) => makeClient({ url: "", headers: { "x-fleetfrog-owner": owner } });

export function asOwner<A, E extends ClientError>(
  owner: string,
  call: (client: Client) => Effect.Effect<A, E>,
) {
  return connect(owner).pipe(
    Effect.flatMap(call),
    Effect.timeout("15 seconds"),
    Effect.scoped,
    Effect.mapError((error) =>
      error._tag === "TimeoutError"
        ? new ProjectError({ reason: "Unavailable" })
        : displayError(error),
    ),
  );
}

export const watchProjects = (owner: string) =>
  Stream.unwrap(connect(owner).pipe(Effect.map((client) => client("WatchProjects", {})))).pipe(
    Stream.mapError(displayError),
  );
