import { Effect } from "effect";

export function canCopy() {
  return globalThis.isSecureContext && "clipboard" in navigator;
}

const plainText = "text/plain";

function write(text: string | (() => Promise<string>)) {
  if (typeof text === "string") {
    return navigator.clipboard.writeText(text);
  }

  const loading = text().then((loaded) => new Blob([loaded], { type: plainText }));

  return navigator.clipboard.write([new ClipboardItem({ [plainText]: loading })]);
}

export const copyText = (text: string | (() => Promise<string>)) =>
  Effect.tryPromise({ try: () => write(text), catch: () => undefined }).pipe(Effect.isSuccess);
