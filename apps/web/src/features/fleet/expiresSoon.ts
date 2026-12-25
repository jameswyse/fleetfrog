import { DateTime, Duration } from "effect";

const warnedBefore = Duration.days(14);

export function expiresSoon(expiresAt: DateTime.Utc, now: DateTime.Utc) {
  return DateTime.isLessThanOrEqualTo(expiresAt, DateTime.addDuration(now, warnedBefore));
}
