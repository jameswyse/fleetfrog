import { Effect, Stream } from "effect";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { T3ProjectRpcs } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";

import { requesterOf } from "../activity/auditLog.ts";
import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { withPicture } from "../icons/iconPictures.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { T3ProjectUpdates } from "./t3ProjectUpdates.ts";

const requireAdmin = requireOwner.pipe(
  Effect.filterOrFail(
    ({ role }) => role === "admin",
    () => new Denied(),
  ),
);

export const T3ProjectHandlers = T3ProjectRpcs.toLayer(
  Effect.gen(function* () {
    const { plan, update } = yield* T3ProjectUpdates;

    return {
      PlanT3Projects: (_, { headers }) =>
        requireAdmin.pipe(
          Effect.flatMap(({ owner }) => plan(owner)),
          Effect.map((result) =>
            headers[iconHeader] === iconVersion
              ? result
              : { ...result, projects: result.projects.map(withPicture) },
          ),
          rpcStorage,
        ),
      UpdateT3Projects: ({ changes }) =>
        Stream.unwrap(
          Effect.map(requireAdmin, (caller) =>
            update({ owner: caller.owner, by: requesterOf(caller) }, changes),
          ),
        ).pipe(streamStorage),
    };
  }),
);
