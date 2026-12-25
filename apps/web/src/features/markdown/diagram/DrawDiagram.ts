import { Effect, RcRef, Schema, Semaphore } from "effect";
import { Query } from "effect/ui";

class DiagramUndrawn extends Schema.TaggedError<
  DiagramUndrawn,
  { readonly brand: unique symbol }
>()("DiagramUndrawn", { cause: Schema.Defect() }) {}

const Drawing = Schema.Struct({
  light: Schema.String,
  dark: Schema.String,
  width: Schema.Finite,
  height: Schema.Finite,
});
export type Drawing = typeof Drawing.Type;

const startWorker = Effect.acquireRelease(
  Effect.try({
    try: () => new Worker(new URL("./diagramWorker.ts", import.meta.url), { type: "module" }),
    catch: (cause) => new DiagramUndrawn({ cause }),
  }),
  (worker) => Effect.sync(() => worker.terminate()),
);

const answerOf = (worker: Worker, source: string) =>
  Effect.callback<unknown, DiagramUndrawn>((resume) => {
    const answered = new AbortController();
    const { signal } = answered;

    const answer = (result: Effect.Effect<unknown, DiagramUndrawn>) => {
      answered.abort();
      resume(result);
    };

    worker.addEventListener("message", ({ data }) => answer(Effect.succeed(data)), { signal });
    worker.addEventListener(
      "error",
      (cause) => answer(Effect.fail(new DiagramUndrawn({ cause }))),
      { signal },
    );
    worker.postMessage(source, []);
  });

export class DrawDiagram extends Query.Service<DrawDiagram>()("Markdown/diagram", {
  args: { source: Schema.String },
  success: Drawing,
  error: DiagramUndrawn,
  staleTime: "Infinity",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const oneAtATime = yield* Semaphore.make(1);
      const idleWorker = yield* RcRef.make({ acquire: startWorker, idleTimeToLive: "1 minute" });

      return ({ source }) =>
        RcRef.get(idleWorker).pipe(
          Effect.flatMap((worker) => answerOf(worker, source)),
          Effect.scoped,
          Effect.timeout("30 seconds"),
          Effect.onError(() => RcRef.invalidate(idleWorker)),
          (drawing) => oneAtATime.withPermit(drawing),
          Effect.flatMap(Schema.decodeUnknownEffect(Drawing)),
          Effect.mapError((cause) => new DiagramUndrawn({ cause })),
        );
    }),
  );
}
