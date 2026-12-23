import { Effect, MutableHashMap, Option } from "effect";

import { isFinal } from "./clientFailure.ts";

import type { ClientError } from "./OwnerClient.ts";

export const stayRefused = <Args, Rest extends ReadonlyArray<unknown>, A, R>(
  read: (args: Args, ...rest: Rest) => Effect.Effect<A, ClientError, R>,
) =>
  Effect.sync(() => {
    const refusals = MutableHashMap.empty<Args, ClientError>();

    return (args: Args, ...rest: Rest) =>
      read(args, ...rest).pipe(
        Effect.tap(() => Effect.sync(() => MutableHashMap.remove(refusals, args))),
        Effect.tapError((error) =>
          Effect.sync(() => isFinal(error) && MutableHashMap.set(refusals, args, error)),
        ),
        Effect.mapError((error) =>
          Option.getOrElse(MutableHashMap.get(refusals, args), () => error),
        ),
      );
  });
