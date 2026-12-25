import { DateTime, Duration } from "effect";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const warnedBefore = Duration.days(14);

export interface EndingKey {
  readonly expiresAt: DateTime.Utc;
  readonly expired: boolean;
}

export function endingKey({ tailscale }: Machine, now: DateTime.Utc): EndingKey | null {
  const expiresAt = tailscale?.keyExpiresAt ?? null;

  if (
    expiresAt === null ||
    DateTime.isGreaterThan(expiresAt, DateTime.addDuration(now, warnedBefore))
  ) {
    return null;
  }

  return { expiresAt, expired: DateTime.isLessThanOrEqualTo(expiresAt, now) };
}
