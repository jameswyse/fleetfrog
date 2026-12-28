import { DateTime, Duration } from "effect";

import type { ActiveAlert, AlertCondition } from "@fleetfrog/protocol/domain/alert";

export type AlertWording = Pick<ActiveAlert, "title" | "detail" | "fixPath" | "machineId">;

interface Asked {
  readonly condition: AlertCondition;
  readonly subject: string;
}

export interface HoldingAnswer extends Asked, AlertWording {
  readonly state: "holds";
  readonly after: Duration.Duration;
  readonly since: DateTime.Utc | null;
}

interface EasingAnswer extends Asked, AlertWording {
  readonly state: "easing";
}

export type AlertAnswer =
  | HoldingAnswer
  | EasingAnswer
  | (Asked & { readonly state: "clear" })
  | (Asked & { readonly state: "unknown" });

export function holding(
  asked: Asked,
  answer: AlertWording & Partial<Pick<HoldingAnswer, "after" | "since">>,
): HoldingAnswer {
  return { ...asked, state: "holds", after: Duration.zero, since: null, ...answer };
}

export const easing = (asked: Asked, wording: AlertWording): AlertAnswer => ({
  ...asked,
  state: "easing",
  ...wording,
});

export const clear = (asked: Asked): AlertAnswer => ({ ...asked, state: "clear" });

export const unknown = (asked: Asked): AlertAnswer => ({ ...asked, state: "unknown" });

const dayFormat = new Intl.DateTimeFormat("en-AU", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

export const describeDay = (at: DateTime.Utc) => dayFormat.format(DateTime.toDateUtc(at));

const warnedBefore = Duration.days(14);

export const expiresSoon = (expiresAt: DateTime.Utc, now: DateTime.Utc) =>
  DateTime.isLessThanOrEqualTo(expiresAt, DateTime.addDuration(now, warnedBefore));
