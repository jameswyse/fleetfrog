import { Context, Effect, Layer, Option, Ref } from "effect";
import { Headers } from "effect/http";

import type { Viewer } from "@fleetfrog/protocol/dashboard/rpcs";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export class DashboardAddresses extends Context.Service<
  DashboardAddresses,
  {
    readonly remember: (viewer: Viewer, headers: Headers.Headers) => Effect.Effect<void>;
    readonly lastUsedBy: (user: UserId | null) => Effect.Effect<string | null>;
  }
>()("fleetfrog/DashboardAddresses") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const addresses = yield* Ref.make<ReadonlyMap<UserId | null, string>>(new Map());

      return {
        remember: Effect.fnUntraced(function* (viewer, headers) {
          const origin = Headers.get(headers, "origin").pipe(
            Option.map((address) => new URL(address).origin),
          );

          if (Option.isSome(origin)) {
            const user = viewer._tag === "SignedIn" ? viewer.userId : null;

            yield* Ref.update(addresses, (current) => new Map(current).set(user, origin.value));
          }
        }),
        lastUsedBy: Effect.fnUntraced(function* (user) {
          return (yield* Ref.get(addresses)).get(user) ?? null;
        }),
      };
    }),
  );
}
