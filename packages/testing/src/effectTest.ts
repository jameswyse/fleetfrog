import { Cause, Effect, Exit, Layer } from "effect";
import { TestClock, TestConsole } from "effect/testing";

import type { Scope } from "effect";

export type TestServices = TestClock.TestClock | TestConsole.TestConsole;

export type EffectTest = (context: { readonly signal: AbortSignal }) => Promise<void>;

const testServices = Layer.mergeAll(TestConsole.layer, TestClock.layer());

const run = async <A, E>(effect: Effect.Effect<A, E>, signal: AbortSignal) => {
  const exit = await Effect.runPromiseExit(effect, { signal });

  if (Exit.isFailure(exit)) {
    const failure = Cause.squash(exit.cause);
    throw failure instanceof Error ? failure : new Error(Cause.pretty(exit.cause));
  }
};

export const testEffect =
  <A, E>(test: () => Effect.Effect<A, E, Scope.Scope | TestServices>): EffectTest =>
  ({ signal }) =>
    run(test().pipe(Effect.scoped, Effect.provide(testServices)), signal);

export const liveEffect =
  <A, E>(test: () => Effect.Effect<A, E, Scope.Scope>): EffectTest =>
  ({ signal }) =>
    run(Effect.scoped(test()), signal);
