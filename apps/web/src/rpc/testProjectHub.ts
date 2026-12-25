import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import { RpcTest } from "effect/rpc";

import { ClientAuthentication, CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ProjectWatchRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { Hub, makeHubClient } from "./Hub.ts";
import { testDashboard } from "./testDashboard.ts";

import type {
  Denied,
  LiveProjects,
  ProjectsUnavailable,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";

import type { DashboardClient } from "./dashboardClient.ts";
import type { HubState } from "./Hub.ts";

type WatchProjects = () => Stream.Stream<
  typeof LiveProjects.Type,
  Denied | ProjectsUnavailable | StorageUnavailable
>;

const signedIn = Layer.succeed(ClientAuthentication, (effect) =>
  Effect.provideService(effect, CurrentCaller, {
    _tag: "Owner",
    role: "admin",
    owner: UserId.make("00000000-0000-4000-8000-000000000000"),
    projects: Effect.succeed("all" as const),
    history: Effect.succeed("all" as const),
    write: Effect.void,
  }),
);

export const projectConnection = Effect.fnUntraced(function* (watch: WatchProjects) {
  const { client } = yield* testDashboard;

  const { WatchProjects } = yield* RpcTest.makeClient(ProjectWatchRpcs).pipe(
    Effect.provide([ProjectWatchRpcs.toLayer({ WatchProjects: watch }), signedIn]),
  );

  return { ...client, WatchProjects };
});

export const testProjectHub = Effect.fnUntraced(function* (watch: WatchProjects) {
  const connection = yield* SubscriptionRef.make<DashboardClient | null>(
    yield* projectConnection(watch),
  );

  const status = yield* SubscriptionRef.make<HubState["status"]>("Live");
  const hub = yield* makeHubClient(connection, yield* Effect.scope);

  return {
    connection,
    status,
    layer: Layer.mock(Hub, {
      ...hub,
      fleet: SubscriptionRef.changes(status).pipe(
        Stream.map((current) => ({ status: current, snapshot: null })),
      ),
    }),
  };
});
