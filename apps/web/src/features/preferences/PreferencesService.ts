import { Context, Effect, Layer, Semaphore, Stream, SubscriptionRef } from "effect";
import { Query } from "effect/ui";

import { unreachable } from "#/rpc/dashboardClient.ts";
import { Hub } from "#/rpc/Hub.ts";
import { SessionService, viewer } from "#/rpc/SessionService.ts";
import { Preferences } from "@fleetfrog/protocol/domain/preferences";

import { apply, loadCopy, preferenceKey, saveCopy } from "./preferenceCopy.ts";

const makePreferences = Effect.gen(function* () {
  const session = yield* SessionService;
  const hub = yield* Hub;
  const lock = yield* Semaphore.make(1);
  const state = yield* SubscriptionRef.make(loadCopy());

  const show = (next: Preferences) =>
    Effect.sync(() => apply(next)).pipe(Effect.andThen(SubscriptionRef.set(state, next)));

  yield* show(yield* SubscriptionRef.get(state));
  yield* session.changes.pipe(
    Stream.map((s) => (s._tag === "Open" || s._tag === "SignedIn" ? s.preferences : null)),
    Stream.changes,
    Stream.runForEach((prefs) =>
      prefs === null
        ? Effect.void
        : Effect.sync(() => saveCopy(prefs)).pipe(Effect.andThen(show(prefs)), lock.withPermits(1)),
    ),
    Effect.forkScoped,
  );
  yield* Stream.fromEventListener<StorageEvent>(window, "storage").pipe(
    Stream.filter((e) => preferenceKey(e.key)),
    Stream.runForEach(() => Effect.suspend(() => show(loadCopy())).pipe(lock.withPermits(1))),
    Effect.forkScoped,
  );

  const change = Effect.fn("Preferences.change")(function* (patch: Partial<Preferences>) {
    const current = yield* session.current;

    if (current._tag === "Unreachable") {
      return yield* Effect.fail(unreachable);
    }

    const owner = viewer(current);

    return yield* Effect.gen(function* () {
      if (owner === null || viewer(yield* session.current) !== owner) {
        return yield* Effect.fail("You switched accounts before this change was saved.");
      }

      const previous = yield* SubscriptionRef.get(state);
      const next = { ...previous, ...patch };
      yield* show(next);
      yield* hub
        .request((client) => client.SetPreferences({ preferences: next }))
        .pipe(
          Effect.mapError((error) => error.message),
          Effect.onError(() => show(previous)),
        );
      saveCopy(next);

      return undefined;
    }).pipe(lock.withPermits(1));
  });

  return { change, changes: SubscriptionRef.changes(state), current: SubscriptionRef.get(state) };
});

export class PreferencesService extends Context.Service<
  PreferencesService,
  Effect.Success<typeof makePreferences>
>()("web/PreferencesService") {
  static readonly layer = Layer.effect(this, makePreferences);
}
export class CurrentPreferences extends Query.StreamService<CurrentPreferences>()(
  "web/CurrentPreferences",
  { args: {}, success: Preferences },
) {
  static readonly layer = this.toLayer(Effect.map(PreferencesService, (s) => () => s.changes));
}
