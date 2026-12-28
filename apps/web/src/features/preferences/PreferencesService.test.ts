import { Context, Effect, Exit, Fiber, Layer, Queue, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { SessionService, type SessionState } from "#/rpc/SessionService.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import {
  defaultPreferences,
  PreferencesPatch,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesService } from "./PreferencesService.ts";
import { saveView } from "./SavePreference.ts";

const regularRows = {
  projects: { ...defaultPreferences.projects, compact: false },
} satisfies Partial<Preferences>;

const dark = { colorScheme: "dark" } satisfies Partial<Preferences>;

function memoryStorage() {
  const items = new Map<string, string>();

  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const browserPage = Effect.acquireRelease(
  Effect.sync(() => {
    const root = { dataset: {}, removeAttribute: () => {}, toggleAttribute: () => true };
    Object.assign(globalThis, {
      window: new EventTarget(),
      localStorage: memoryStorage(),
      document: { documentElement: root },
    });
  }),
  () =>
    Effect.sync(() => {
      Reflect.deleteProperty(globalThis, "window");
      Reflect.deleteProperty(globalThis, "localStorage");
      Reflect.deleteProperty(globalThis, "document");
    }),
);

const openPreferences = Effect.fnUntraced(function* (saved: Partial<Preferences> = {}) {
  yield* browserPage;

  const session: SessionState = {
    _tag: "Open",
    preferences: { ...defaultPreferences, ...saved },
    repositoryLayout: unsavedRepositoryLayout,
  };

  const { hub, requests, write } = yield* testDashboard;

  const services = yield* Layer.build(
    PreferencesService.layer.pipe(
      Layer.provide([
        Layer.mock(Hub, hub),
        Layer.mock(SessionService, {
          current: Effect.succeed(session),
          changes: Stream.make(session),
          replacePreferences: () => Effect.void,
        }),
      ]),
    ),
  );

  return { service: Context.get(services, PreferencesService), requests, write };
});

test(
  "two quick changes both show at once and both reach the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write } = yield* openPreferences();
      const both = { ...defaultPreferences, ...regularRows, ...dark };

      const first = yield* service.change(regularRows).pipe(Effect.forkChild);
      const { id } = yield* Queue.take(requests);
      const second = yield* service.change(dark).pipe(Effect.forkChild);
      yield* service.changes.pipe(
        Stream.filter(({ colorScheme }) => colorScheme === "dark"),
        Stream.runHead,
      );
      assert.deepEqual(yield* service.current, both);

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: id,
        exit: Exit.succeed({ ...defaultPreferences, ...regularRows }),
      });
      yield* Fiber.join(first);
      const last = yield* Queue.take(requests);
      assert.deepEqual(last.payload, { patch: dark });
      assert.equal(last.headers["x-fleetfrog-owner"], "open");
      yield* write({ _tag: "Exit", clientId: 0, requestId: last.id, exit: Exit.succeed(both) });
      yield* Fiber.join(second);
      assert.deepEqual(yield* service.current, both);
    }),
  ),
);

test(
  "a row-height change arriving between Apply and the save does not get overwritten by nesting",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests } = yield* openPreferences();
      yield* TestHost.settle;
      const current = yield* service.current;

      const { args } = saveView(AsyncResult.success(current), "sessions", {
        ...current.sessions,
        nested: false,
      });

      const key = "fleetfrog.sessionsView";
      localStorage.setItem(key, JSON.stringify({ ...current.sessions, compact: false }));
      window.dispatchEvent(Object.assign(new Event("storage"), { key }));
      yield* TestHost.settle;
      assert.equal((yield* service.current).sessions.compact, false);

      assert(Schema.is(Schema.Struct({ patch: PreferencesPatch }))(args));
      yield* service.change(args.patch).pipe(Effect.forkChild);
      assert.deepEqual((yield* Queue.take(requests)).payload, {
        patch: { sessions: { nested: false } },
      });
      assert.equal((yield* service.current).sessions.compact, false);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "two Usage options chosen quickly both show, and each is sent on its own",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests } = yield* openPreferences({ usage: { columns: ["output"] } });
      yield* TestHost.settle;

      yield* service.change({ usage: { range: "week" } }).pipe(Effect.forkChild);
      yield* service.change({ usage: { by: "model" } }).pipe(Effect.forkChild);
      yield* TestHost.settle;

      assert.deepEqual((yield* service.current).usage, {
        columns: ["output"],
        range: "week",
        by: "model",
      });
      assert.deepEqual((yield* Queue.take(requests)).payload, {
        patch: { usage: { range: "week" } },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a change the hub refuses is dropped without undoing the one made after it",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write } = yield* openPreferences();

      const refused = yield* service.change(regularRows).pipe(Effect.exit, Effect.forkChild);
      const { id } = yield* Queue.take(requests);
      const kept = yield* service.change(dark).pipe(Effect.forkChild);
      yield* service.changes.pipe(
        Stream.filter(({ colorScheme }) => colorScheme === "dark"),
        Stream.runHead,
      );

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      assert(Exit.isFailure(yield* Fiber.join(refused)));

      const last = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: last.id,
        exit: Exit.succeed({ ...defaultPreferences, ...dark }),
      });
      yield* Fiber.join(kept);
      assert.deepEqual(yield* service.current, { ...defaultPreferences, ...dark });
    }),
  ),
);

test(
  "a change still shows after the page that made it closes",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write } = yield* openPreferences();
      const both = { ...defaultPreferences, ...regularRows, ...dark };

      const page = yield* service.change(regularRows).pipe(Effect.forkChild);
      const { id } = yield* Queue.take(requests);
      yield* Fiber.interrupt(page);
      assert.deepEqual(yield* service.current, { ...defaultPreferences, ...regularRows });

      const next = yield* service.change(dark).pipe(Effect.forkChild);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: id,
        exit: Exit.succeed({ ...defaultPreferences, ...regularRows }),
      });
      const last = yield* Queue.take(requests);
      assert.deepEqual(last.payload, { patch: dark });
      yield* write({ _tag: "Exit", clientId: 0, requestId: last.id, exit: Exit.succeed(both) });
      yield* Fiber.join(next);
      assert.deepEqual(yield* service.current, both);
    }),
  ),
);

test(
  "a change made on another computer shows after the next save",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write } = yield* openPreferences();
      const both = { ...defaultPreferences, ...regularRows, ...dark };

      const saving = yield* service.change(dark).pipe(Effect.forkChild);
      const { id, payload } = yield* Queue.take(requests);
      assert.deepEqual(payload, { patch: dark });
      yield* write({ _tag: "Exit", clientId: 0, requestId: id, exit: Exit.succeed(both) });
      yield* Fiber.join(saving);
      assert.deepEqual(yield* service.current, both);
    }),
  ),
);

test(
  "a change in another tab keeps the scripts setting, and projects opened there show here",
  testEffect(() =>
    Effect.gen(function* () {
      const { service } = yield* openPreferences({ libraryScripts: true, fahrenheit: true });
      yield* TestHost.settle;

      const changeInAnotherTab = (key: string, value: string | null) => {
        if (value === null) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, value);
        }

        window.dispatchEvent(Object.assign(new Event("storage"), { key }));
      };

      changeInAnotherTab("fleetfrog.colorScheme", "dark");
      yield* TestHost.settle;
      const themed = yield* service.current;
      assert.equal(themed.colorScheme, "dark");
      assert.equal(themed.libraryScripts, true);
      assert.equal(themed.fahrenheit, true);

      changeInAnotherTab("fleetfrog.fahrenheit", null);
      yield* TestHost.settle;
      assert.equal((yield* service.current).fahrenheit, false);

      changeInAnotherTab("fleetfrog.openLibraryProjects", "[null]");
      yield* TestHost.settle;
      assert.deepEqual((yield* service.current).openLibraryProjects, [null]);

      changeInAnotherTab("fleetfrog.libraryScripts", null);
      yield* TestHost.settle;
      assert.equal((yield* service.current).libraryScripts, false);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
