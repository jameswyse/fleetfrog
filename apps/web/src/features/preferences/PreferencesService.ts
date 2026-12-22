import { Context, Effect, Layer, Semaphore, Stream, SubscriptionRef } from "effect";
import { Query } from "effect/ui";

import { Hub, WriteRejected } from "#/rpc/Hub.ts";
import { SessionService, viewer } from "#/rpc/SessionService.ts";
import { Preferences } from "@fleetfrog/protocol/domain/preferences";

import { apply, loadCopy, preferenceKey, saveCopy } from "./preferenceCopy.ts";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";

type Change = Partial<Preferences>;

interface State {
  readonly saved: Preferences;
  readonly unsaved: ReadonlyArray<Change>;
}

function shown({ saved, unsaved }: State) {
  const preferences = { ...saved };

  for (const change of unsaved) {
    Object.assign(preferences, change);
  }

  return preferences;
}

const makePreferences = Effect.gen(function* () {
  const session = yield* SessionService;
  const hub = yield* Hub;
  const lock = yield* Semaphore.make(1);
  const state = yield* SubscriptionRef.make<State>({ saved: loadCopy(), unsaved: [] });
  const current = Effect.map(SubscriptionRef.get(state), shown);

  const update = (next: (state: State) => State) =>
    SubscriptionRef.updateAndGet(state, next).pipe(
      Effect.tap((updated) => Effect.sync(() => apply(shown(updated)))),
    );

  const load = (saved: Preferences) => update((previous) => ({ ...previous, saved }));

  apply(yield* current);
  yield* session.changes.pipe(
    Stream.map((s) => (s._tag === "Open" || s._tag === "SignedIn" ? s.preferences : null)),
    Stream.changes,
    Stream.runForEach((prefs) =>
      prefs === null
        ? Effect.void
        : Effect.sync(() => saveCopy(prefs)).pipe(Effect.andThen(load(prefs)), lock.withPermits(1)),
    ),
    Effect.forkScoped,
  );
  yield* Stream.fromEventListener<StorageEvent>(window, "storage").pipe(
    Stream.filter((e) => preferenceKey(e.key)),
    Stream.runForEach(() => Effect.suspend(() => load(loadCopy())).pipe(lock.withPermits(1))),
    Effect.forkScoped,
  );

  const change = Effect.fn("Preferences.change")(function* (patch: Change) {
    const opened = yield* session.current;

    if (opened._tag === "Unreachable") {
      return yield* new WriteRejected("Disconnected");
    }

    const owner = viewer(opened);
    const unsaved = { ...patch };

    const forget = ({ saved, unsaved: changes }: State) => ({
      saved,
      unsaved: changes.filter((other) => other !== unsaved),
    });

    const save = (client: DashboardClient) =>
      Effect.gen(function* () {
        if (owner === null || viewer(yield* session.current) !== owner) {
          return yield* new WriteRejected("ViewerChanged");
        }

        const { saved } = yield* SubscriptionRef.get(state);
        const next = { ...saved, ...patch };
        yield* client.SetPreferences({ preferences: next });
        saveCopy(next);
        yield* update((latest) => ({ ...forget(latest), saved: next }));

        return undefined;
      }).pipe(lock.withPermits(1), Effect.asVoid);

    return yield* hub.write((client) =>
      update((previous) => ({ ...previous, unsaved: [...previous.unsaved, unsaved] })).pipe(
        Effect.andThen(save(client)),
        Effect.ensuring(update(forget)),
      ),
    );
  });

  return {
    change,
    changes: SubscriptionRef.changes(state).pipe(Stream.map(shown), Stream.changes),
    current,
  };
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
