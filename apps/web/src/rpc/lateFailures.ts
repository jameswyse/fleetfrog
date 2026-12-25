import { Context, Effect, MutableRef, Queue, Schema, Stream } from "effect";
import { Router } from "effect/ui";

export const WriteProblem = Schema.Union([
  Schema.TaggedStruct("Refused", { reason: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("Unconfirmed", {}),
]);
export type WriteProblem = typeof WriteProblem.Type;

export const LateFailure = Schema.Struct({
  task: Schema.NullOr(Schema.String),
  page: Schema.String,
  problem: WriteProblem,
});
export type LateFailure = typeof LateFailure.Type;

interface Listener {
  readonly page: () => string;
  readonly report: (failure: LateFailure) => Effect.Effect<void>;
}

export const LateFailureListener = Context.Reference<MutableRef.MutableRef<Listener | null>>(
  "web/LateFailureListener",
  { defaultValue: () => MutableRef.make<Listener | null>(null) },
);

export const lateFailures = Stream.unwrap(
  Effect.gen(function* () {
    const current = yield* LateFailureListener;
    const router = yield* Router.Router;
    const failures = yield* Queue.unbounded<LateFailure>();

    const listener: Listener = {
      page: () => router.location().url,
      report: (failure) => Queue.offer(failures, failure).pipe(Effect.asVoid),
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => MutableRef.set(current, listener)),
      () => Effect.sync(() => MutableRef.compareAndSet(current, listener, null)),
    );

    return Stream.fromQueue(failures);
  }),
);
