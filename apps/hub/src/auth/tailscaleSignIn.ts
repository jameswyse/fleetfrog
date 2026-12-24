import { Effect } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { authResponse, forbidden, signedInResponse } from "./authResponse.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { tailnetIdentity, TailscaleRejected } from "./tailnetIdentity.ts";
import { UserStore } from "./userStore.ts";

export const tailscaleSignIn = HttpRouter.add(
  "POST",
  "/auth/tailscale",
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (isCrossOrigin(request)) {
      return forbidden;
    }

    const auth = yield* AuthSettingsStore;
    const sessions = yield* DashboardSessions;
    const users = yield* UserStore;

    const result = yield* auth.modifyEffect((latest) =>
      Effect.gen(function* () {
        if (auth.overridden || !latest.tailscale) {
          return yield* new TailscaleRejected({ reason: "Off" });
        }

        const { id: userId } = yield* users
          .signInFromTailscale(yield* tailnetIdentity)
          .pipe(
            Effect.catchTag("EmailTaken", () =>
              Effect.fail(new TailscaleRejected({ reason: "EmailTaken" })),
            ),
          );

        return [{ userId, token: yield* sessions.start(userId) }, latest] as const;
      }),
    );

    return yield* signedInResponse(result);
  }).pipe(authResponse),
);
