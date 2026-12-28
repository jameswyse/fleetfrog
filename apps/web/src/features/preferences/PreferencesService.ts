import { Context, Effect, Layer, Schema, Semaphore, Stream, SubscriptionRef } from "effect";
import { Query } from "effect/ui";

import { Hub, WriteRejected } from "#/rpc/Hub.ts";
import { SessionService, type SessionState, viewer } from "#/rpc/SessionService.ts";
import { changePreferences, Preferences } from "@fleetfrog/protocol/domain/preferences";

import { apply, loadCopy, preferenceKey, saveCopy } from "./preferenceCopy.ts";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";
import type { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";

interface State {
  readonly owner: string | null;
  readonly saved: Preferences;
  readonly unsaved: ReadonlyArray<PreferencesPatch>;
}

function shown({ saved, unsaved }: State) {
  return unsaved.reduce(changePreferences, saved);
}

function savedPreferences(session: SessionState) {
  return session._tag === "Open" || session._tag === "SignedIn"
    ? { owner: viewer(session), saved: session.preferences }
    : null;
}

const makePreferences = Effect.gen(function* () {
  const session = yield* SessionService;
  const hub = yield* Hub;
  const lock = yield* Semaphore.make(1);

  const state = yield* SubscriptionRef.make<State>({
    owner: null,
    saved: loadCopy(),
    unsaved: [],
  });

  const current = Effect.map(SubscriptionRef.get(state), shown);

  const update = (next: (state: State) => State) =>
    SubscriptionRef.updateAndGet(state, next).pipe(
      Effect.tap((updated) => Effect.sync(() => apply(shown(updated)))),
    );

  const load = (saved: Preferences) => update((previous) => ({ ...previous, saved }));

  apply(yield* current);

  const loadSession = Effect.gen(function* () {
    const latest = savedPreferences(yield* session.current);

    if (latest) {
      saveCopy(latest.saved);
      yield* update((previous) => ({ ...previous, ...latest }));
    }
  }).pipe(lock.withPermits(1));

  yield* session.changes.pipe(
    Stream.map(savedPreferences),
    Stream.changes,
    Stream.runForEach(() => loadSession),
    Effect.forkScoped,
  );
  yield* Stream.fromEventListener<StorageEvent>(window, "storage").pipe(
    Stream.filter((e) => preferenceKey(e.key)),
    Stream.runForEach(() => Effect.suspend(() => load(loadCopy())).pipe(lock.withPermits(1))),
    Effect.forkScoped,
  );

  const change = Effect.fn("Preferences.change")(function* (patch: PreferencesPatch) {
    const opened = yield* session.current;

    if (opened._tag === "Unreachable") {
      return yield* new WriteRejected("Disconnected");
    }

    const owner = viewer(opened);
    const unsaved = { ...patch };

    const forget = ({ unsaved: changes, ...kept }: State) => ({
      ...kept,
      unsaved: changes.filter((other) => other !== unsaved),
    });

    const save = (client: DashboardClient) =>
      Effect.gen(function* () {
        if (owner === null || viewer(yield* session.current) !== owner) {
          return yield* new WriteRejected("ViewerChanged");
        }

        const saved = yield* client.SetPreferences(
          { patch },
          { headers: { "x-fleetfrog-owner": owner } },
        );

        yield* session.replacePreferences(owner, saved);
        saveCopy(saved);
        yield* update((latest) => ({ ...forget(latest), saved }));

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
    loaded: SubscriptionRef.changes(state).pipe(
      Stream.map((latest) => ({ owner: latest.owner, preferences: shown(latest) })),
      Stream.changes,
    ),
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

export class LoadedPreferences extends Query.StreamService<LoadedPreferences>()(
  "web/LoadedPreferences",
  {
    args: {},
    success: Schema.Struct({ owner: Schema.NullOr(Schema.String), preferences: Preferences }),
  },
) {
  static readonly layer = this.toLayer(Effect.map(PreferencesService, (s) => () => s.loaded));
}
