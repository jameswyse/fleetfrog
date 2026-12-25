import type { AuthSettings, SignInSwitches } from "@fleetfrog/protocol/domain/user";

import type { UserRecord } from "./userStore.ts";

export function lockoutReason(
  settings: AuthSettings,
  self: UserRecord,
  method: keyof SignInSwitches,
  { tailscaleAvailable }: { readonly tailscaleAvailable: boolean },
) {
  const providerName = settings.oidc?.providerName ?? "the provider";

  const others = [
    {
      method: "passwords",
      on: settings.passwords,
      usable: self.passwordHash !== null,
      fix: "set yourself a password under Users",
    },
    {
      method: "provider",
      on: settings.provider,
      usable:
        self.oidc !== null && (settings.signedInSinceProviderChange?.includes(self.id) ?? true),
      fix: `sign in through ${providerName} once`,
    },
    {
      method: "tailscale",
      on: settings.tailscale && tailscaleAvailable,
      usable: self.tailscaleLogin !== null,
      fix: "sign in through Tailscale once",
    },
  ].filter((other) => other.method !== method && other.on);

  if (others.length === 0) {
    return "Turn on another sign-in method first.";
  }

  if (others.some((other) => other.usable)) {
    return null;
  }

  const without = { passwords: "a password", provider: providerName, tailscale: "Tailscale" }[
    method
  ];

  return `You couldn't sign in again without ${without}. First, ${others.map((other) => other.fix).join(", or ")}.`;
}
