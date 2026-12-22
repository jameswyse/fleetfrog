import { Effect } from "effect";

export const copyText = (text: string) =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(text),
    catch: () => undefined,
  }).pipe(Effect.isSuccess);
