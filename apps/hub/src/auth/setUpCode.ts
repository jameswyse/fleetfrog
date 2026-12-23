import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { DateTime, Duration, Effect } from "effect";

import { AuthSettingsStore } from "./authSettingsStore.ts";

import type { AuthSettings } from "@fleetfrog/protocol/domain/user";

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const lifetime = Duration.hours(1);

function hashCode(code: string) {
  const typed = code.toUpperCase().replaceAll(/[^0-9A-Z]/gu, "");

  return createHash("sha256").update(typed).digest("hex");
}

export const createSetUpCode = Effect.fn("createSetUpCode")(function* () {
  const characters = Array.from(randomBytes(16), (byte) => alphabet[byte % alphabet.length]);
  const code = characters.join("").replaceAll(/.{4}(?=.)/gu, "$&-");
  const expiresAt = DateTime.addDuration(yield* DateTime.now, lifetime);

  yield* AuthSettingsStore.use((auth) =>
    auth.update((latest) => ({ ...latest, setUpCode: { hash: hashCode(code), expiresAt } })),
  );

  return code;
});

export const acceptsSetUpCode = Effect.fnUntraced(function* (
  { setUpCode }: AuthSettings,
  code: string,
) {
  return (
    setUpCode !== undefined &&
    timingSafeEqual(Buffer.from(setUpCode.hash), Buffer.from(hashCode(code))) &&
    (yield* DateTime.isFuture(setUpCode.expiresAt))
  );
});
