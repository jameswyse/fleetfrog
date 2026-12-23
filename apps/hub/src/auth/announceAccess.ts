import { Effect } from "effect";

import { isSignInOn } from "@fleetfrog/protocol/domain/user";

import { AuthSettingsStore } from "./authSettingsStore.ts";
import { createSetUpCode } from "./setUpCode.ts";

export const announceAccess = Effect.gen(function* () {
  const auth = yield* AuthSettingsStore;

  if (auth.overridden) {
    yield* Effect.logWarning(
      "Sign-in is off because FLEETFROG_AUTH_MODE is none. Anyone who can open the dashboard can use it as an admin.",
    );
  } else if (!isSignInOn(yield* auth.current)) {
    yield* Effect.log(
      `Nobody can sign in yet. Open the dashboard and enter this set-up code to create your account: ${yield* createSetUpCode()}`,
    );
  }
});
