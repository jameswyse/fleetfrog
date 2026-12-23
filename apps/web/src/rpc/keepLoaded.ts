import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { Query } from "effect/ui";

type Failable = { readonly _tag: string };

const final: ReadonlyArray<string> = ["Denied", "LibraryItemMissing", "LibraryVersionMissing"];

function outdatedSuccess<A, E extends Failable>(result: AsyncResult.AsyncResult<A, E>) {
  return AsyncResult.isFailure(result) &&
    !Option.exists(AsyncResult.error(result), ({ _tag }) => final.includes(_tag))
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

export function keepLoadedPages<
  A extends { readonly pages: ReadonlyArray<unknown>; readonly more: Query.More<E> },
  E extends Failable,
>(result: AsyncResult.AsyncResult<A, E>, hasNext: (last: A["pages"][number]) => boolean) {
  const kept = keepLoaded(result);

  return Option.isNone(outdatedSuccess(result))
    ? kept
    : AsyncResult.map(kept, (list) => {
        const last = list.pages.at(-1);

        return list.more._tag === "End" && last !== undefined && hasNext(last)
          ? { ...list, more: { _tag: "Available" as const } }
          : list;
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
