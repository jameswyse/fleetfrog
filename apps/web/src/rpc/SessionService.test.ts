import { Effect, Exit, Fiber, Layer, Queue, Schema, Stream } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { RpcClient } from "effect/rpc";
import { TestClock } from "effect/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Session } from "@fleetfrog/protocol/dashboard/auth";
import { ClientRpcs, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { unsavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { connection } from "./OwnerClient.ts";
import { SessionService } from "./SessionService.ts";
import { admin } from "./testDashboard.ts";

import type { RpcMessage } from "effect/rpc";

const methods = { passwords: true, provider: null, tailscale: null };

const signedIn: Session = {
  _tag: "SignedIn",
  user: admin,
  methods,
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
};

const refusingClient = Effect.gen(function* () {
  const requests = yield* Queue.unbounded<RpcMessage.RequestId>();

  const { client, write } = yield* RpcClient.makeNoSerialization(ClientRpcs, {
    flatten: true,
    onFromClient: ({ message }) =>
      message._tag === "Request" ? Effect.asVoid(Queue.offer(requests, message.id)) : Effect.void,
  });

  yield* Stream.fromQueue(requests).pipe(
    Stream.runForEach((requestId) =>
      write({ _tag: "Exit", clientId: 0, requestId, exit: Exit.fail(new Denied()) }),
    ),
    Effect.forkScoped,
  );

  return client;
});

const startSession = Effect.fnUntraced(function* (answer: () => Effect.Effect<Session>) {
  const http = HttpClient.make((request) =>
    answer().pipe(
      Effect.flatMap(Schema.encodeEffect(Schema.toCodecJson(Session))),
      Effect.orDie,
      Effect.map((session) => HttpClientResponse.fromWeb(request, Response.json(session))),
    ),
  ).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

  const services = yield* Layer.build(
    SessionService.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http))),
  );

  const session = yield* SessionService.pipe(Effect.provideContext(services));
  yield* session.refresh();

  const { request } = connection(yield* refusingClient, session.refresh());

  return { session, refused: Effect.flip(request((client) => client("ListGrants", {}))) };
});

test(
  "the first request refused after a session ends signs the person out, and they stay told why until they sign in",
  testEffect(() =>
    Effect.gen(function* () {
      let answer: Session = signedIn;
      const { session, refused } = yield* startSession(() => Effect.succeed(answer));

      answer = { _tag: "SignedOut", methods };
      assert.equal((yield* refused)._tag, "Denied");
      assert.deepEqual(yield* session.current, { ...answer, sessionEnded: true });

      yield* session.refresh();
      assert.deepEqual(yield* session.current, { ...answer, sessionEnded: true });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a request refused for another reason keeps the person signed in",
  testEffect(() =>
    Effect.gen(function* () {
      const { session, refused } = yield* startSession(() => Effect.succeed(signedIn));

      assert.equal((yield* refused)._tag, "Denied");
      assert.equal((yield* session.current)._tag, "SignedIn");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused request stays refused when the hub is slow to say who is signed in",
  testEffect(() =>
    Effect.gen(function* () {
      let answer: Effect.Effect<Session> = Effect.succeed(signedIn);
      const { refused } = yield* startSession(() => answer);

      answer = Effect.never;
      yield* Effect.forkChild(Effect.forever(TestClock.adjust("1 second")));
      assert.equal((yield* refused)._tag, "Denied");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session check that stalls doesn't stop the next one finding that the session ended",
  testEffect(() =>
    Effect.gen(function* () {
      let answer: Effect.Effect<Session> = Effect.succeed(signedIn);
      const { session, refused } = yield* startSession(() => answer);

      answer = Effect.never;
      yield* Effect.forkChild(session.refresh(), { startImmediately: true });
      answer = Effect.succeed({ _tag: "SignedOut", methods });
      const pending = yield* Effect.forkChild(refused);
      yield* TestClock.adjust("15 seconds");
      assert.equal((yield* Fiber.join(pending))._tag, "Denied");
      assert.equal((yield* session.current)._tag, "SignedOut");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a visitor who wasn't signed in isn't told that a session ended",
  testEffect(() =>
    Effect.gen(function* () {
      const signedOut: Session = { _tag: "SignedOut", methods };
      const { session } = yield* startSession(() => Effect.succeed(signedOut));

      assert.deepEqual(yield* session.current, signedOut);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const refreshedThrough = (answer: () => Response | null) => {
  const client = HttpClient.make((request) => {
    const response = answer();

    return response === null
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, response));
  }).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

  return SessionService.use((session) => session.refresh()).pipe(
    Effect.provide(
      SessionService.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client))),
    ),
  );
};

const answeredWith = (status: number, headers: HeadersInit = {}) =>
  refreshedThrough(() => new Response(null, { status, headers }));

test(
  "the hub is away while a proxy or the starting page answers for it",
  testEffect(() =>
    Effect.gen(function* () {
      assert.equal((yield* answeredWith(502)).hubAway, true);
      assert.equal((yield* answeredWith(503)).hubAway, true);
      assert.equal((yield* answeredWith(503, { "x-fleetfrog-hub": "starting" })).hubAway, true);
    }),
  ),
);

test(
  "the hub isn't away when it answers with an error or the connection is lost",
  testEffect(() =>
    Effect.gen(function* () {
      assert.equal((yield* answeredWith(503, { "x-fleetfrog-hub": "ready" })).hubAway, false);
      assert.equal((yield* answeredWith(429)).hubAway, false);
      assert.equal((yield* refreshedThrough(() => null)).hubAway, false);
    }),
  ),
);

test(
  "an older refresh cannot undo a save and the next refresh can turn scripts off again",
  testEffect(() =>
    Effect.gen(function* () {
      let answer: Effect.Effect<Session> = Effect.succeed(signedIn);
      const { session } = yield* startSession(() => answer);
      const saved = { ...defaultPreferences, libraryScripts: true, blurPersonal: true };

      const scripts = yield* session.changes.pipe(
        Stream.filter((state) => state._tag === "SignedIn"),
        Stream.map((state) => state.preferences.libraryScripts),
        Stream.changes,
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );

      answer = Effect.sleep("1 second").pipe(Effect.as(signedIn));
      const old = yield* Effect.forkChild(session.refresh(), { startImmediately: true });
      yield* session.replacePreferences(admin.id, saved);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(old);
      assert.match(yield* session.current, { preferences: saved });
      answer = Effect.succeed(signedIn);
      yield* session.refresh();
      assert.deepEqual(yield* Fiber.join(scripts), [false, true, false]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saving preferences during a refresh still lets the hub end the session",
  testEffect(() =>
    Effect.gen(function* () {
      let answer: Effect.Effect<Session> = Effect.succeed(signedIn);
      const { session } = yield* startSession(() => answer);
      answer = Effect.sleep("1 second").pipe(Effect.as({ _tag: "SignedOut" as const, methods }));
      const old = yield* Effect.forkChild(session.refresh(), { startImmediately: true });
      yield* session.replacePreferences(admin.id, { ...defaultPreferences, blurPersonal: true });
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(old);
      assert.equal((yield* session.current)._tag, "SignedOut");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
