import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { ClientError } from "#/rpc/OwnerClient.ts";

export function failureOf(
  ...results: ReadonlyArray<AsyncResult.AsyncResult<unknown, ClientError>>
) {
  return results.flatMap((result) =>
    AsyncResult.isFailure(result) ? [Option.getOrNull(AsyncResult.error(result))] : [],
  )[0];
}

export function describeFailure(error: ClientError | null, action: string) {
  if (error?._tag === "Denied") {
    return "Access denied. You can only read your own sessions. Check which account you're using.";
  }

  return error?._tag === "SearchTimeout"
    ? "That search took too long. Try a longer phrase."
    : `Couldn’t ${action}. Check your connection and try again.`;
}
