import { Effect, Schema } from "effect";

import { AuthSettingsStore } from "./authSettingsStore.ts";
import { confirmPassword } from "./confirmPassword.ts";
import { tailnetIdentity } from "./tailnetIdentity.ts";

import type { UserRecord } from "./userStore.ts";

class OwnerUnconfirmed extends Schema.TaggedError<
  OwnerUnconfirmed,
  { readonly brand: unique symbol }
>()("OwnerUnconfirmed", {}) {}

export const confirmOwner = Effect.fnUntraced(function* (account: UserRecord, password: string) {
  const { passwords, tailscale } = yield* AuthSettingsStore.use((auth) => auth.methods);

  if (passwords && account.passwordHash !== null) {
    return yield* confirmPassword(account, password);
  }

  const visitor = tailscale
    ? yield* tailnetIdentity.pipe(
        Effect.catchTag("TailscaleRejected", () => Effect.fail(new OwnerUnconfirmed())),
      )
    : null;

  if (visitor === null || visitor.login !== account.tailscaleLogin) {
    return yield* new OwnerUnconfirmed();
  }

  return undefined;
});
