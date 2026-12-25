import { Effect, Stream } from "effect";

import {
  CurrentViewer,
  ActivityRpcs,
  Forbidden,
  viewerRole,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { batchTier } from "@fleetfrog/protocol/domain/activity";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import { ActionDispatcher } from "../actions/actionDispatcher.ts";
import { ActivityFeed } from "../activity/activityFeed.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { dashboardActor } from "./dashboardActor.ts";

const currentReader = CurrentViewer.useSync((viewer) => ({
  userId: viewer._tag === "SignedIn" ? viewer.userId : null,
  role: viewerRole(viewer),
}));

export const ActivityHandlers = ActivityRpcs.toLayer(
  Effect.gen(function* () {
    const dispatcher = yield* ActionDispatcher;
    const activity = yield* ActivityFeed;

    return {
      StartBatch: ({ request }) =>
        Effect.gen(function* () {
          if (!mayRun(viewerRole(yield* CurrentViewer), batchTier(request))) {
            return yield* new Forbidden();
          }

          return { batchId: yield* dispatcher.start(request, yield* dashboardActor) };
        }).pipe(rpcStorage),
      Cancel: ({ target }) =>
        CurrentViewer.pipe(
          Effect.flatMap((viewer) => dispatcher.cancel(target, viewerRole(viewer))),
          rpcStorage,
        ),
      WatchRuns: () =>
        Stream.unwrap(Effect.map(currentReader, activity.watchRuns)).pipe(streamStorage),
      WatchActivity: (query) =>
        Stream.unwrap(
          Effect.map(currentReader, (reader) => activity.watchActivity({ ...query, reader })),
        ).pipe(streamStorage),
      WatchBatch: ({ batchId }) =>
        Stream.unwrap(
          Effect.map(currentReader, (reader) => activity.watchBatch(batchId, reader)),
        ).pipe(streamStorage),
    };
  }),
);
