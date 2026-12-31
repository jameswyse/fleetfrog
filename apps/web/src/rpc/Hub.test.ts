import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Queue,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { RpcClient, RpcClientError, type RpcMessage } from "effect/rpc";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { machine } from "#/features/actions/testActionTargets.ts";
import { DashboardRpcs, Forbidden } from "@fleetfrog/protocol/dashboard/rpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { makeHubClient, statusAfterDisconnect } from "./Hub.ts";
import { testDashboard } from "./testDashboard.ts";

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

  const hub = yield* makeHubClient(
    yield* SubscriptionRef.make<DashboardClient | null>(client),
    yield* Effect.scope,
  );

  const writing = yield* hub
    .write((rpc) => rpc.UpdateCleanup({ change: { branch: "release", ignored: true } }))
    .pipe(Effect.result, Effect.forkChild);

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

      const hub = yield* makeHubClient(
        yield* SubscriptionRef.make<DashboardClient | null>(client),
        yield* Effect.scope,
      );

      const failure = yield* Effect.flip(
        hub.write((rpc) => rpc.UpdateCleanup({ change: { branch: "release", ignored: true } })),
      );

      assert.equal(failure._tag, "HubRequestUnconfirmed");
      assert.match(failure.message, /may have/i);
      assert.match(failure.message, /check/i);
      assert.match(failure.message, /try again/i);
    }),
  ),
);

test(
  "closing a page interrupts its pending checkout inspection",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, interrupts } = yield* testDashboard;

      const reading = yield* hub
        .request((rpc) =>
          rpc.InspectCheckout({ machineId: machine.id, path: "/work/app", worktree: null }),
        )
        .pipe(Effect.forkChild);

      const request = yield* Queue.take(requests);
      yield* Fiber.interrupt(reading);
      const exit = yield* Fiber.await(reading);
      assert(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
      assert.equal(yield* Queue.take(interrupts), request.id);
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
  "a write without a client fails before sending",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* makeHubClient(
        yield* SubscriptionRef.make<DashboardClient | null>(null),
        yield* Effect.scope,
      );

      const failure = yield* Effect.flip(
        hub.write((rpc) => rpc.UpdateCleanup({ change: { branch: "release", ignored: true } })),
      );

      assert.equal(failure._tag, "HubRequestFailed");
      assert.match(failure.message, /reload/i);
    }),
  ),
);

test(
  "a page feed receives the next client's snapshot after the old client shuts down",
  testEffect(() =>
    Effect.gen(function* () {
      const first = yield* rpcConnection;
      const current = yield* SubscriptionRef.make<DashboardClient | null>(first.client);
      const { watch } = yield* makeHubClient(current, yield* Effect.scope);
      const received = yield* Deferred.make<void>();
      const firstEnded = yield* Deferred.make<void>();

      const users = yield* watch((rpc) =>
        rpc.WatchUsers().pipe(Stream.ensuring(Deferred.succeed(firstEnded, undefined))),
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

      assert.deepEqual(yield* Fiber.join(users), [
        { _tag: "Ready", value: [] },
        { _tag: "Ready", value: [] },
      ]);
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
      const hub = yield* makeHubClient(current, yield* Effect.scope);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const submitted = yield* hub
        .write((client) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);

            return yield* client.UpdateCleanup({ change: { branch: "release", ignored: true } });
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

test(
  "a permission refusal stops the feed until the connection changes",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write, current } = yield* testDashboard;
      const replacement = yield* testDashboard;

      const reading = yield* hub
        .watch((client) => client.WatchUsers())
        .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);

      const first = yield* Queue.take(requests);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: first.id,
        exit: Exit.fail(new Forbidden()),
      });
      yield* TestClock.adjust("4 seconds");
      assert.equal(yield* Queue.size(requests), 0);
      yield* SubscriptionRef.set(current, replacement.client);
      const retry = yield* Queue.take(replacement.requests);
      yield* replacement.write({ _tag: "Chunk", clientId: 0, requestId: retry.id, values: [[]] });
      const [failure, recovered] = yield* Fiber.join(reading);
      assert(failure?._tag === "Failed" && !failure.retrying);
      assert.deepEqual(recovered, { _tag: "Ready", value: [] });
    }),
  ),
);

const closedWith = (code: number) =>
  Exit.fail(new RpcClientError.RpcClientError({ reason: new Socket.SocketCloseError({ code }) }));

const refused = Exit.fail(
  new RpcClientError.RpcClientError({
    reason: new Socket.SocketOpenError({ kind: "Unknown", cause: new Error("refused") }),
  }),
);

test("a hub that shut down is restarting until it answers, and a lost one is unreachable", () => {
  const stopped = statusAfterDisconnect(closedWith(1001), "Live");
  assert.equal(stopped, "Restarting");
  assert.equal(statusAfterDisconnect(refused, stopped), "Restarting");

  const lost = statusAfterDisconnect(closedWith(1006), "Live");
  assert.equal(lost, "Reconnecting");
  assert.equal(statusAfterDisconnect(refused, lost), "Reconnecting");
});

test(
  "a read made before the hub connects waits for it, but not for long",
  testEffect(() =>
    Effect.gen(function* () {
      const { client, write, sent } = yield* rpcConnection;
      const current = yield* SubscriptionRef.make<DashboardClient | null>(null);
      const hub = yield* makeHubClient(current, yield* Effect.scope);
      const plan = { projects: [], machines: [] };
      const read = hub.request((rpc) => rpc.PlanT3Projects());

      const tooLong = yield* read.pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      assert.equal((yield* Fiber.join(tooLong))._tag, "HubRequestFailed");

      const waiting = yield* Effect.forkChild(read);
      yield* TestClock.adjust("5 seconds");
      yield* SubscriptionRef.set(current, client);
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: yield* Deferred.await(sent),
        exit: Exit.succeed(plan),
      });
      assert.deepEqual(yield* Fiber.join(waiting), plan);
    }),
  ),
);
