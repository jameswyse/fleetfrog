import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

export function keepLoaded<A, E extends { readonly _tag: string }>(
  result: AsyncResult.AsyncResult<A, E>,
): AsyncResult.AsyncResult<A, E> {
  if (
    !AsyncResult.isFailure(result) ||
    Option.exists(AsyncResult.error(result), ({ _tag }) => _tag === "Denied")
  ) {
    return result;
  }

  return Option.match(result.previousSuccess, {
    onNone: () => result,
    onSome: ({ value, timestamp }) =>
      AsyncResult.success(value, { timestamp, waiting: result.waiting }),
  });
}

export function loadedValue<A, E extends { readonly _tag: string }>(
  result: AsyncResult.AsyncResult<A, E>,
) {
  const kept = keepLoaded(result);

  return AsyncResult.isSuccess(kept) ? kept.value : null;
}

export type LoadResult = AsyncResult.AsyncResult<unknown, { readonly _tag: string }>;

export function isOutdated(results: ReadonlyArray<LoadResult>) {
  return results.some((result) => AsyncResult.isFailure(result) && keepLoaded(result) !== result);
}
