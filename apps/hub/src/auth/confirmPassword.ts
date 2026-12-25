import { Duration, Effect, Option } from "effect";

import { TooManyAttempts, WrongPassword } from "@fleetfrog/protocol/dashboard/rpcs";

import { LoginThrottle } from "./loginThrottle.ts";
import { checkPassword } from "./passwords.ts";

import type { UserRecord } from "./userStore.ts";

export const confirmPassword = Effect.fnUntraced(function* (
  { email, passwordHash }: Pick<UserRecord, "email" | "passwordHash">,
  password: string,
) {
  const throttle = yield* LoginThrottle;
  const attempt = { email, address: null };
  const wait = yield* throttle.reserve(attempt);

  if (Option.isSome(wait)) {
    return yield* new TooManyAttempts({
      retryAfterSeconds: Math.ceil(Duration.toSeconds(wait.value)),
    });
  }

  if (!(yield* checkPassword({ password, hash: passwordHash }))) {
    return yield* new WrongPassword();
  }

  return yield* throttle.succeeded(attempt);
});
