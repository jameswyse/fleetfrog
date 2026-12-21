import { Cause, Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { RpcClient, RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";
import { assert, test } from "ubqtest";

import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { makeRequest } from "./Hub.ts";

const pendingWrite = Effect.gen(function* () {
  const connection = yield* Scope.fork(yield* Effect.scope);
  const sent = yield* Deferred.make<void>();

  const { client } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
    onFromClient: ({ message }) =>
      message._tag === "Request"
        ? Deferred.succeed(sent, undefined).pipe(Effect.asVoid)
        : Effect.void,
  }).pipe(Scope.provide(connection));

  const request = makeRequest(Effect.succeed(client));

  const writing = yield* request((rpc) =>
    rpc.UpdateCleanup({ cleanup: defaultCleanupSettings }),
  ).pipe(Effect.result, Effect.forkChild);

  yield* Deferred.await(sent);

  return { writing, connection };
});

test(
  "losing the client during a write asks the caller to check before retrying",
  testEffect(() =>
    Effect.gen(function* () {
      const { writing, connection } = yield* pendingWrite;
      yield* Scope.close(connection, Exit.void);
      const result = yield* Fiber.join(writing);
      assert(result._tag === "Failure");
      assert.match(result.failure, /may have/i);
      assert.match(result.failure, /try again/i);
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

      const request = makeRequest(Effect.succeed(client));

      const message = yield* Effect.flip(
        request((rpc) => rpc.UpdateCleanup({ cleanup: defaultCleanupSettings })),
      );

      assert.match(message, /may have/i);
      assert.match(message, /check/i);
      assert.match(message, /try again/i);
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
