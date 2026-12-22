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

export function shownValue<A>(result: AsyncResult.AsyncResult<A, ClientError>) {
  return failureOf(result)?._tag === "Denied" ? null : Option.getOrNull(AsyncResult.value(result));
}

export function describeFailure(error: ClientError | null, action: string) {
  if (error?._tag === "Denied") {
    return "The hub refused this request. Only the person who owns these sessions can read them. Check which account you’re using.";
  }

  return error?._tag === "SearchTimeout"
    ? "That search took too long. Try a more distinctive word."
    : `Couldn’t ${action}. Check your connection and try again.`;
}
