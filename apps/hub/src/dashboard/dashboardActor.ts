import { Effect } from "effect";

import { CurrentViewer } from "@fleetfrog/protocol/dashboard/rpcs";

import { UserStore } from "../auth/userStore.ts";

import type { Actor } from "@fleetfrog/protocol/domain/activity";

import type { StorageError } from "../persistence/storageFailure.ts";

export const dashboardActor: Effect.Effect<Actor, StorageError, CurrentViewer | UserStore> =
  Effect.gen(function* () {
    const viewer = yield* CurrentViewer;

    if (viewer._tag === "Anyone") {
      return null;
    }

    const users = yield* UserStore;

    return yield* users.find(viewer.userId).pipe(
      Effect.flatMap(users.describe),
      Effect.map(({ id, displayName }) => ({ userId: id, name: displayName })),
      Effect.catchTag("UserNotFound", () => Effect.succeed(null)),
    );
  });
