import { Effect } from "effect";

import { makeClient, type Client } from "../../packages/protocol/src/dashboard/clientApi.ts";

import type { Installation } from "./installation.ts";

export function asOwner<A, E>(
  { url }: Installation,
  cookie: string,
  use: (client: Client) => Effect.Effect<A, E>,
) {
  return Effect.runPromise(
    makeClient({ url, headers: { cookie } }).pipe(
      Effect.flatMap(use),
      Effect.scoped,
      Effect.timeout("30 seconds"),
    ),
  );
}
