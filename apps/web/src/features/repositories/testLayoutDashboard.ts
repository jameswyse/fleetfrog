import { Context, Effect, Layer, SubscriptionRef } from "effect";

import { Hub } from "#/rpc/Hub.ts";
import { SessionService, type SessionState } from "#/rpc/SessionService.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import {
  defaultRepositoryLayout,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { RepositoryLayoutService } from "./RepositoryLayoutService.ts";

export const testLayoutDashboard = Effect.fn("testLayoutDashboard")(function* (
  layout: RepositoryLayout = defaultRepositoryLayout,
) {
  const session = yield* SubscriptionRef.make<SessionState>({
    _tag: "Open",
    preferences: defaultPreferences,
    repositoryLayout: { layout, revision: 0 },
  });

  const { hub, requests, write, current } = yield* testDashboard;

  const services = RepositoryLayoutService.layer.pipe(
    Layer.provide([
      Layer.mock(Hub, hub),
      Layer.mock(SessionService, {
        current: SubscriptionRef.get(session),
        changes: SubscriptionRef.changes(session),
      }),
    ]),
  );

  const service = Context.get(yield* Layer.build(services), RepositoryLayoutService);

  return { service, requests, write, current, session };
});
