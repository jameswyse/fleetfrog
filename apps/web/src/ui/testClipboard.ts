import { Effect } from "effect";

export const clipboard = Effect.acquireRelease(
  Effect.sync(() => {
    const written: string[] = [];
    const access = { allowed: true };

    const writeText = (text: string) =>
      access.allowed
        ? Promise.resolve(void written.push(text))
        : Promise.reject(new Error("NotAllowedError"));

    const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: { clipboard: { writeText } },
      configurable: true,
    });

    return { written, access, before };
  }),
  ({ before }) =>
    Effect.sync(() => {
      Reflect.deleteProperty(globalThis, "navigator");

      if (before) {
        Object.defineProperty(globalThis, "navigator", before);
      }
    }),
);
