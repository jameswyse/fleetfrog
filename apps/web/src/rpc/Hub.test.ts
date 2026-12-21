import { Cause, Deferred, Effect, Exit, Fiber, Scope, Stream, SubscriptionRef } from "effect";
import { RpcClient, RpcClientError, type RpcMessage } from "effect/rpc";
import { Socket } from "effect/socket";
import { assert, test } from "ubqtest";

import { DashboardRpcs, Forbidden } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { makeHubClient } from "./Hub.ts";

import type { DashboardClient } from "./dashboardClient.ts";

const rpcConnection = Effect.gen(function* () {
  const connection = yield* Scope.fork(yield* Effect.scope);
  const sent = yield* Deferred.make<RpcMessage.RequestId>();

  const { client, write } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
    onFromClient: ({ message }) =>
      message._tag === "Request"
        ? Deferred.succeed(sent, message.id).pipe(Effect.asVoid)
        : Effect.void,
  }).pipe(Scope.provide(connection));

  return { client, connection, write, sent };
});

const pendingWrite = Effect.gen(function* () {
  const { client, connection, write, sent } = yield* rpcConnection;

  const { request } = makeHubClient(
    yield* SubscriptionRef.make<DashboardClient | null>(client),
    yield* Effect.scope,
  );

  const writing = yield* request((rpc) =>
    rpc.UpdateCleanup({ cleanup: defaultCleanupSettings }),
  ).pipe(Effect.result, Effect.forkChild);

  const requestId = yield* Deferred.await(sent);

  return { writing, connection, write, requestId };
});

test(
  "client shutdown leaves a pending write unconfirmed",
  testEffect(() =>
    Effect.gen(function* () {
      const { writing, connection } = yield* pendingWrite;
      yield* Scope.close(connection, Exit.void);
      const result = yield* Fiber.join(writing);
      assert(result._tag === "Failure");
      assert.equal(result.failure._tag, "HubRequestUnconfirmed");
    }),
  ),
);

test(
  "a closed socket warns that the hub may have applied the write",
  testEffect(() =>
    Effect.gen(function* () {
      const closed = new RpcClientError.RpcClientError({
        reason: new Socket.SocketCloseError({ code: 1006 }),
      });

      const { client } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
        onFromClient: () => Effect.fail(closed),
      });

      const { request } = makeHubClient(
        yield* SubscriptionRef.make<DashboardClient | null>(client),
        yield* Effect.scope,
      );

      const failure = yield* Effect.flip(
        request((rpc) => rpc.UpdateCleanup({ cleanup: defaultCleanupSettings })),
      );

      assert.equal(failure._tag, "HubRequestUnconfirmed");
      assert.match(failure.message, /may have/i);
      assert.match(failure.message, /check/i);
      assert.match(failure.message, /try again/i);
    }),
  ),
);

test(
  "cancelling a request delivers no result to the caller",
  testEffect(() =>
    Effect.gen(function* () {
      const { writing } = yield* pendingWrite;
      yield* Fiber.interrupt(writing);
      const exit = yield* Fiber.await(writing);
      assert(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
    }),
  ),
);

for (const [reason, exit] of [
  ["storage error", Exit.fail(new StorageUnavailable())],
  ["server defect", Exit.die(new Error("Handler failed"))],
] as const) {
  test(
    `a ${reason} can arrive after a write takes effect`,
    testEffect(() =>
      Effect.gen(function* () {
        const { writing, write, requestId } = yield* pendingWrite;
        yield* write({ _tag: "Exit", clientId: 0, requestId, exit });
        const result = yield* Fiber.join(writing);
        assert(result._tag === "Failure");
        assert.equal(result.failure._tag, "HubRequestUnconfirmed");
      }),
    ),
  );
}

test(
  "the hub's permission refusal reaches the caller as a failed request",
  testEffect(() =>
    Effect.gen(function* () {
      const { writing, write, requestId } = yield* pendingWrite;
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId,
        exit: Exit.fail(new Forbidden()),
      });
      const result = yield* Fiber.join(writing);
      assert(result._tag === "Failure");
      assert.equal(result.failure._tag, "HubRequestFailed");
      assert.match(result.failure.message, /admin/i);
    }),
  ),
);

test(
  "a request without a client fails before sending",
  testEffect(() =>
    Effect.gen(function* () {
      const { request } = makeHubClient(
        yield* SubscriptionRef.make<DashboardClient | null>(null),
        yield* Effect.scope,
      );

      const failure = yield* Effect.flip(
        request((rpc) => rpc.UpdateCleanup({ cleanup: defaultCleanupSettings })),
      );

      assert.equal(failure._tag, "HubRequestFailed");
      assert.match(failure.message, /reconnect/i);
    }),
  ),
);

test(
  "a page feed receives the next client's snapshot after the old client shuts down",
  testEffect(() =>
    Effect.gen(function* () {
      const first = yield* rpcConnection;
      const current = yield* SubscriptionRef.make<DashboardClient | null>(first.client);
      const { watch } = makeHubClient(current, yield* Effect.scope);
      const received = yield* Deferred.make<void>();
      const firstEnded = yield* Deferred.make<void>();

      const users = yield* watch((rpc) =>
        rpc.WatchUsers().pipe(
          Stream.catch(() => Stream.empty),
          Stream.ensuring(Deferred.succeed(firstEnded, undefined)),
        ),
      ).pipe(
        Stream.tap(() => Deferred.succeed(received, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );

      const firstId = yield* Deferred.await(first.sent);
      yield* first.write({ _tag: "Chunk", clientId: 0, requestId: firstId, values: [[]] });
      yield* Deferred.await(received);
      yield* Scope.close(first.connection, Exit.void);
      yield* Deferred.await(firstEnded);
      yield* SubscriptionRef.set(current, null);
      const next = yield* rpcConnection;
      yield* SubscriptionRef.set(current, next.client);
      yield* Deferred.await(next.sent).pipe(
        Effect.flatMap((requestId) =>
          next.write({ _tag: "Chunk", clientId: 0, requestId, values: [[]] }),
        ),
        Effect.forkChild,
      );

      assert.deepEqual(yield* Fiber.join(users), [[], []]);
    }),
  ),
);

test(
  "a submitted write stays on its original client after navigation and a viewer change",
  testEffect(() =>
    Effect.gen(function* () {
      const original = yield* rpcConnection;
      const replacement = yield* rpcConnection;
      const current = yield* SubscriptionRef.make<DashboardClient | null>(original.client);
      const hub = makeHubClient(current, yield* Effect.scope);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const submitted = yield* hub
        .write((client) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);

            return yield* client.UpdateCleanup({ cleanup: defaultCleanupSettings });
          }),
        )
        .pipe(Effect.forkChild);

      yield* Deferred.await(started);
      yield* Fiber.interrupt(submitted);
      yield* SubscriptionRef.set(current, replacement.client);
      yield* Deferred.succeed(release, undefined);

      const target = yield* Effect.raceAllFirst([
        Deferred.await(original.sent).pipe(Effect.as("original")),
        Deferred.await(replacement.sent).pipe(Effect.as("replacement")),
      ]);

      assert.equal(target, "original");
      yield* original.write({
        _tag: "Exit",
        clientId: 0,
        requestId: yield* Deferred.await(original.sent),
        exit: Exit.succeed(undefined),
      });
    }),
  ),
);
