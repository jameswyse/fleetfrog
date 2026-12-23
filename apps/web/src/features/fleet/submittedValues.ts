import { Equal } from "effect";

export function latest<A>(submitted: ReadonlyArray<A>, saved: A): A {
  return submitted.at(-1) ?? saved;
}

export function afterReport<A>(
  submitted: ReadonlyArray<A>,
  reported: A,
  { unchanged, pending }: { readonly unchanged: boolean; readonly pending: number },
): ReadonlyArray<A> {
  const confirmed = Math.max(0, submitted.length - pending);

  const index = submitted.findLastIndex(
    (value, i) => i < confirmed && Equal.equals(value, reported),
  );

  if (index < 0) {
    return unchanged ? submitted : submitted.slice(confirmed);
  }

  return submitted.slice(index + 1);
}
