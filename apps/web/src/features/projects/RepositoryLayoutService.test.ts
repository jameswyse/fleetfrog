import { Context, Effect, Exit, Fiber, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { RpcClient, type RpcGroup, type RpcMessage } from "effect/rpc";
import { assert, test } from "ubqtest";

import { Hub, makeHubClient } from "#/rpc/Hub.ts";
import { SessionService, type SessionState } from "#/rpc/SessionService.ts";
import { DashboardRpcs, RepositoryLayoutChanged } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import {
  defaultRepositoryLayout,
  unsavedRepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { RepositoryLayoutService } from "./RepositoryLayoutService.ts";

import type { DashboardClient } from "#/rpc/dashboardClient.ts";

type Request = RpcMessage.Request<RpcGroup.Rpcs<typeof DashboardRpcs>>;

const session: SessionState = {
  _tag: "Open",
  preferences: defaultPreferences,
  repositoryLayout: unsavedRepositoryLayout,
};

test(
  "a layout edit preserves a newer sort order saved in another tab",
  testEffect(() =>
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<Request>();

      const { client, write } = yield* RpcClient.makeNoSerialization(DashboardRpcs, {
        onFromClient: ({ message }) =>
          message._tag === "Request"
            ? Queue.offer(requests, message).pipe(Effect.asVoid)
            : Effect.void,
      });

      const current = yield* SubscriptionRef.make<DashboardClient | null>(client);

      const services = RepositoryLayoutService.layer.pipe(
        Layer.provide([
          Layer.mock(Hub, makeHubClient(current, yield* Effect.scope)),
          Layer.mock(SessionService, {
            current: Effect.succeed(session),
            changes: Stream.make(session),
          }),
        ]),
      );

      const service = Context.get(yield* Layer.build(services), RepositoryLayoutService);

      const saving = yield* service
        .change((layout) => ({ ...layout, groupByOwner: true }))
        .pipe(Effect.forkChild);

      const first = yield* Queue.take(requests);
      const newer = { ...defaultRepositoryLayout, sort: "updated" as const };
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: first.id,
        exit: Exit.fail(new RepositoryLayoutChanged({ current: { revision: 1, layout: newer } })),
      });
      const retry = yield* Queue.take(requests);
      const expected = { ...newer, groupByOwner: true };
      assert.deepEqual(retry.payload, { layout: expected, revision: 1 });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: retry.id,
        exit: Exit.succeed({ revision: 2 }),
      });
      yield* Fiber.join(saving);
      assert.deepEqual(yield* service.current, expected);
    }),
  ),
);
