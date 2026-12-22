import { Effect, Schema } from "effect";

class CopyRefused extends Schema.TaggedError<CopyRefused, { readonly brand: unique symbol }>()(
  "CopyRefused",
  {},
) {}

export const copyText = (text: string) =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(text),
    catch: () => new CopyRefused(),
  }).pipe(Effect.isSuccess);
