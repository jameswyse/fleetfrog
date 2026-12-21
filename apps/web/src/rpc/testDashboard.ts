import { DateTime, Effect, Queue, SubscriptionRef } from "effect";
import { RpcClient, type RpcGroup, type RpcMessage } from "effect/rpc";

import { makeHubClient } from "#/rpc/Hub.ts";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { Email, UserId, type User } from "@fleetfrog/protocol/domain/user";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";

type Request = RpcMessage.Request<RpcGroup.Rpcs<typeof DashboardRpcs>>;

export const testDashboard = Effect.gen(function* () {
  const requests = yield* Queue.unbounded<Request>();

  const { client, write } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
    onFromClient: ({ message }) =>
      message._tag === "Request" ? Queue.offer(requests, message).pipe(Effect.asVoid) : Effect.void,
  });

  const current = yield* SubscriptionRef.make<DashboardClient | null>(client);

  return { requests, client, write, current, hub: makeHubClient(current) };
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
