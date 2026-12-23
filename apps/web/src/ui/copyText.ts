import { Effect } from "effect";

export function canCopy() {
  return globalThis.isSecureContext && "clipboard" in navigator;
}

export const copyText = (text: string) =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(text),
    catch: () => undefined,
  }).pipe(Effect.isSuccess);
