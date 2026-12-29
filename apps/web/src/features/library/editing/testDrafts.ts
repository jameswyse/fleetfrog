import { Effect } from "effect";

const storageIn = (kept: Map<string, string>) =>
  new Proxy(
    {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    },
    {
      ownKeys: () => [...kept.keys()],
      getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
    },
  );

export const rememberDrafts = Effect.acquireRelease(
  Effect.sync(() => {
    const kept = new Map<string, string>();

    Object.assign(globalThis, { localStorage: storageIn(kept) });

    return kept;
  }),
  () => Effect.sync(() => Reflect.deleteProperty(globalThis, "localStorage")),
);
