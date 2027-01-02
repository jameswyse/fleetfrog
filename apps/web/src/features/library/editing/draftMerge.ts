import { Effect, Predicate, Schema } from "effect";

import { joinText } from "./textForm.ts";

import type { MergeInput } from "./mergeText.ts";

export const Choice = Schema.Literals(["draft", "latest"]);

export const Parts = Schema.Array(
  Schema.Union([
    Schema.String,
    Schema.Struct({
      line: Schema.Int,
      original: Schema.String,
      draft: Schema.String,
      latest: Schema.String,
    }),
  ]),
);

export const Review = Schema.Struct({
  version: Schema.Int,
  position: Schema.Int,
  sha256: Schema.String,
  parts: Parts,
  choices: Schema.Array(Schema.NullOr(Choice)),
});
export type Review = typeof Review.Type;

export function chosenText({ parts, choices }: Review) {
  const text: string[] = [];

  for (const [index, part] of parts.entries()) {
    if (Predicate.isString(part)) {
      text.push(part);
    } else {
      const choice = choices[index];

      if (!choice) {
        return null;
      }

      text.push(part[choice]);
    }
  }

  return joinText(text);
}

export class MergeFailed extends Schema.TaggedError<
  MergeFailed,
  { readonly brand: unique symbol }
>()("MergeFailed", { cause: Schema.Defect() }) {}

export const combine = (input: MergeInput) =>
  typeof Worker === "undefined"
    ? Effect.tryPromise({
        try: async () => (await import("./mergeText.ts")).mergeText(input),
        catch: (cause) => new MergeFailed({ cause }),
      })
    : Effect.acquireUseRelease(
        Effect.try({
          try: () => new Worker(new URL("./mergeWorker.ts", import.meta.url), { type: "module" }),
          catch: (cause) => new MergeFailed({ cause }),
        }),
        (worker) =>
          Effect.callback<unknown, MergeFailed>((resume) => {
            worker.addEventListener("message", ({ data }) => resume(Effect.succeed(data)));
            worker.addEventListener("error", (cause) =>
              resume(Effect.fail(new MergeFailed({ cause }))),
            );
            worker.postMessage(input, []);
          }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Parts)),
            Effect.timeout("15 seconds"),
            Effect.mapError((cause) => new MergeFailed({ cause })),
          ),
        (worker) => Effect.sync(() => worker.terminate()),
      );
