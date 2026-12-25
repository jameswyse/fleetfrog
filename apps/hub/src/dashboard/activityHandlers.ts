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
      WatchRuns: () => activity.watchRuns.pipe(streamStorage),
      WatchActivity: (query) =>
        Stream.unwrap(
          CurrentViewer.pipe(
            Effect.map((viewer) =>
              activity.watchActivity({
                ...query,
                reader: {
                  userId: viewer._tag === "SignedIn" ? viewer.userId : null,
                  role: viewerRole(viewer),
                },
              }),
            ),
          ),
        ).pipe(streamStorage),
      WatchBatch: ({ batchId }) => activity.watchBatch(batchId).pipe(streamStorage),
    };
  }),
);
