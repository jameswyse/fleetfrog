import { DateTime } from "effect";

import { expiresSoon } from "./expiresSoon.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export interface EndingKey {
  readonly expiresAt: DateTime.Utc;
  readonly expired: boolean;
}

export function endingKey({ tailscale }: Machine, now: DateTime.Utc): EndingKey | null {
  const expiresAt = tailscale?.keyExpiresAt ?? null;

  if (expiresAt === null || !expiresSoon(expiresAt, now)) {
    return null;
  }

  return { expiresAt, expired: DateTime.isLessThanOrEqualTo(expiresAt, now) };
}
