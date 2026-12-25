import { DateTime, Effect, Latch, Queue, Scope, SubscriptionRef } from "effect";
import { RpcClient, type RpcGroup, type RpcMessage } from "effect/rpc";

import { makeHubClient } from "#/rpc/Hub.ts";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { Email, UserId, type User } from "@fleetfrog/protocol/domain/user";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";

type Request = RpcMessage.Request<RpcGroup.Rpcs<typeof DashboardRpcs>>;

export const testDashboard = Effect.gen(function* () {
  const requests = yield* Queue.unbounded<Request>();

  const delivery = yield* Latch.make(true);
  const interrupts = yield* Queue.unbounded<RpcMessage.RequestId>();
  const connection = yield* Scope.fork(yield* Effect.scope);

  const { client, write } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
    onFromClient: ({ message }) => {
      if (message._tag === "Interrupt") {
        return Queue.offer(interrupts, message.requestId).pipe(Effect.asVoid);
      }

      return message._tag === "Request"
        ? delivery.await.pipe(Effect.andThen(Queue.offer(requests, message)), Effect.asVoid)
        : Effect.void;
    },
  }).pipe(Scope.provide(connection));

  const current = yield* SubscriptionRef.make<DashboardClient | null>(client);

  return {
    requests,
    delivery,
    interrupts,
    client,
    write,
    current,
    connection,
    hub: yield* makeHubClient(current, yield* Effect.scope),
  };
});

export const admin: User = {
  id: UserId.make(crypto.randomUUID()),
  email: Email.make("ada@example.test"),
  displayName: "Ada",
  role: "admin",
  avatar: { _tag: "None" },
  displayNameFromProvider: false,
  hasPassword: true,
  linkedToProvider: true,
  linkedToTailscale: false,
  createdAt: DateTime.makeUnsafe(0),
  lastSignedInAt: null,
};
