import { CircleAlert, TriangleAlert } from "lucide";

import type { AlertLevel } from "@fleetfrog/protocol/domain/alert";

export const alertTones = {
  critical: "text-danger",
  warning: "text-changes",
} as const satisfies Record<AlertLevel, string>;

export const alertIcons = { critical: CircleAlert, warning: TriangleAlert };
