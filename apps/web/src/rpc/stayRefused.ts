import { Effect, MutableHashSet } from "effect";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { ClientError } from "./OwnerClient.ts";

export const stayRefused = <Args, Rest extends ReadonlyArray<unknown>, A, R>(
  read: (args: Args, ...rest: Rest) => Effect.Effect<A, ClientError, R>,
) =>
  Effect.sync(() => {
    const refused = MutableHashSet.empty<Args>();

    return (args: Args, ...rest: Rest) =>
      read(args, ...rest).pipe(
        Effect.tap(() => Effect.sync(() => MutableHashSet.remove(refused, args))),
        Effect.tapErrorTag("Denied", () => Effect.sync(() => MutableHashSet.add(refused, args))),
        Effect.mapError((error) => (MutableHashSet.has(refused, args) ? new Denied() : error)),
      );
  });
