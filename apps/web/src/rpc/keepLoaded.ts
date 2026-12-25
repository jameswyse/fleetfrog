import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import { isFinal } from "./clientFailure.ts";

import type { Query } from "effect/ui";

type Failable = { readonly _tag: string };

function outdatedSuccess<A, E extends Failable>(result: AsyncResult.AsyncResult<A, E>) {
  return AsyncResult.isFailure(result) && !Option.exists(AsyncResult.error(result), isFinal)
    ? result.previousSuccess
    : Option.none();
}

export function keepLoaded<A, E extends Failable>(
  result: AsyncResult.AsyncResult<A, E>,
): AsyncResult.AsyncResult<A, E> {
  return Option.match(outdatedSuccess(result), {
    onNone: () => result,
    onSome: ({ value, timestamp }) =>
      AsyncResult.success(value, { timestamp, waiting: result.waiting }),
  });
}

export const withPrevious = <A, E extends Failable>(
  result: AsyncResult.AsyncResult<A, E>,
  previous: A | null,
): AsyncResult.AsyncResult<A, E> => {
  if (previous === null) {
    return result;
  }

  if (AsyncResult.isInitial(result)) {
    return AsyncResult.success(previous, { waiting: result.waiting });
  }

  return AsyncResult.isFailure(result) && Option.isNone(result.previousSuccess)
    ? AsyncResult.failure(result.cause, {
        previousSuccess: Option.some(AsyncResult.success(previous)),
        waiting: result.waiting,
      })
    : result;
};

export function keepLoadedPages<
  A extends { readonly pages: ReadonlyArray<unknown>; readonly more: Query.More<E> },
  E extends Failable,
>(result: AsyncResult.AsyncResult<A, E>, hasNext: (last: A["pages"][number]) => boolean) {
  return AsyncResult.map(keepLoaded(result), (list) => {
    const last = list.pages.at(-1);

    if (last === undefined || hasNext(last) === (list.more._tag !== "End")) {
      return list;
    }

    return { ...list, more: { _tag: hasNext(last) ? ("Available" as const) : ("End" as const) } };
  });
}

export function isNextRefused({ more }: { readonly more: Query.More<Failable> }) {
  return more._tag === "Failed" && more.error._tag === "Denied";
}

export function loadedValue<A, E extends Failable>(result: AsyncResult.AsyncResult<A, E>) {
  const kept = keepLoaded(result);

  return AsyncResult.isSuccess(kept) ? kept.value : null;
}

export type LoadResult = AsyncResult.AsyncResult<unknown, Failable>;

export function isOutdated(results: ReadonlyArray<LoadResult>) {
  return results.some((result) => Option.isSome(outdatedSuccess(result)));
}
