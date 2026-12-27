import { Effect } from "effect";

import { isSignInOn } from "@fleetfrog/protocol/domain/user";

import { HubConfig } from "../hubConfig.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { createSetUpCode } from "./setUpCode.ts";

export const announceAccess = Effect.gen(function* () {
  const auth = yield* AuthSettingsStore;
  const { allowedHosts } = yield* HubConfig;

  if (auth.overridden) {
    yield* Effect.logWarning(
      "Sign-in is off because FLEETFROG_AUTH_MODE is none. Anyone who can open the dashboard can use it as an admin.",
    );

    if (allowedHosts === null) {
      yield* Effect.logWarning(
        "The dashboard answers to any host name. Set FLEETFROG_ALLOWED_HOSTS to the names you open it with, so other websites can't use it through your browser.",
      );
    }
  } else if (!isSignInOn(yield* auth.current)) {
    yield* Effect.log(
      `Nobody can sign in yet. Open the dashboard and enter this set-up code to create your account: ${yield* createSetUpCode()}`,
    );
  }
});
