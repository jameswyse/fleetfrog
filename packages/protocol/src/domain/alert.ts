import { Schema, Struct } from "effect";

import { MachineId } from "./machine.ts";

export const AlertId = Schema.String.pipe(Schema.check(Schema.isUUID()), Schema.brand("AlertId"));
export type AlertId = typeof AlertId.Type;

export const AlertLevel = Schema.Literals(["critical", "warning"]);
export type AlertLevel = typeof AlertLevel.Type;

export const alertConditions = {
  "disk-nearly-full": { label: "Disk nearly full", level: "critical", about: "disk" },
  "tailscale-key-expired": {
    label: "Tailscale key expired",
    level: "critical",
    about: "machine",
  },
  "agent-update-failed": { label: "Agent update failed", level: "critical", about: "machine" },
  "integration-not-working": {
    label: "Integration not working",
    level: "critical",
    about: "integration",
  },
  "backup-failed": { label: "Backup failed", level: "critical", about: "destination" },
  "database-indexes-out-of-date": {
    label: "Database indexes out of date",
    level: "critical",
    about: "database",
  },
  "server-offline": { label: "Server offline", level: "warning", about: "server" },
  "tailscale-key-expires-soon": {
    label: "Tailscale key expires soon",
    level: "warning",
    about: "machine",
  },
  "github-token-expires-soon": {
    label: "GitHub token expires soon",
    level: "warning",
    about: "owner",
  },
  "checkouts-unavailable": { label: "Checkouts unavailable", level: "warning", about: "machine" },
  "checkout-unreadable": { label: "Checkout can't be read", level: "warning", about: "checkout" },
} as const satisfies Record<
  string,
  { readonly label: string; readonly level: AlertLevel; readonly about: string }
>;

export const AlertCondition = Schema.Literals(Struct.keys(alertConditions));
export type AlertCondition = typeof AlertCondition.Type;

const conditionsWithoutSignIn: ReadonlyArray<AlertCondition> = [
  "disk-nearly-full",
  "server-offline",
  "agent-update-failed",
  "checkouts-unavailable",
  "checkout-unreadable",
  "database-indexes-out-of-date",
];

export const visibleConditions = ({
  signedIn,
}: {
  readonly signedIn: boolean;
}): ReadonlyArray<AlertCondition> => (signedIn ? AlertCondition.literals : conditionsWithoutSignIn);

export const placeOnMachine = (
  subject: string | undefined,
  machineId: string | null,
): string | null =>
  machineId !== null && subject?.startsWith(`${machineId}/`) === true
    ? subject.slice(machineId.length + 1)
    : null;

export const alertPath = (id: AlertId) => `/alerts?alert=${id}`;

const alertFields = {
  id: AlertId,
  condition: Schema.String,
  subject: Schema.String,
  level: AlertLevel,
  title: Schema.String,
  detail: Schema.String,
  path: Schema.String,
  fixPath: Schema.String,
  startedAt: Schema.DateTimeUtc,
  machineId: Schema.NullOr(MachineId),
};

export const ActiveAlert = Schema.Struct({ ...alertFields, dismissed: Schema.Boolean });
export type ActiveAlert = typeof ActiveAlert.Type;

export const AlertEnding = Schema.Literals(["cleared", "removed", "turnedOff"]);
export type AlertEnding = typeof AlertEnding.Type;

export const PastAlert = Schema.Struct({
  ...alertFields,
  endedAt: Schema.DateTimeUtc,
  endedBecause: AlertEnding,
});
export type PastAlert = typeof PastAlert.Type;

export const PastAlerts = Schema.Struct({
  alerts: Schema.Array(PastAlert),
  hasMore: Schema.Boolean,
});
export type PastAlerts = typeof PastAlerts.Type;

export const pastAlertsPageSize = 50;
export const pastAlertsLimit = 1000;

export const PastAlertsQuery = Schema.Struct({
  conditions: Schema.Array(AlertCondition),
  machines: Schema.Array(MachineId),
  including: Schema.NullOr(AlertId),
  before: Schema.optionalKey(AlertId),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: pastAlertsLimit })),
});
export type PastAlertsQuery = typeof PastAlertsQuery.Type;

export const AlertDismissal = Schema.Struct({ id: AlertId, dismissed: Schema.Boolean });
export type AlertDismissal = typeof AlertDismissal.Type;

export const AlertSwitch = Schema.Struct({
  condition: AlertCondition,
  subject: Schema.optionalKey(Schema.NonEmptyString),
  on: Schema.Boolean,
});
export type AlertSwitch = typeof AlertSwitch.Type;

export const AlertTurnedOff = Schema.Struct({
  condition: Schema.String,
  subject: Schema.optionalKey(Schema.String),
  title: Schema.NullOr(Schema.String),
  machineId: Schema.NullOr(MachineId),
});
export type AlertTurnedOff = typeof AlertTurnedOff.Type;

export const isTurnedOff = (
  turnedOff: ReadonlyArray<Pick<AlertTurnedOff, "condition" | "subject">>,
  { condition, subject }: Pick<AlertTurnedOff, "condition" | "subject">,
) => turnedOff.some((each) => each.condition === condition && each.subject === subject);

const machineSubjects: ReadonlyArray<string> = ["disk", "machine", "server", "checkout"];

const isCondition = Schema.is(AlertCondition);

export const conditionLabel = (condition: string) =>
  isCondition(condition) ? alertConditions[condition].label : condition;

export function switchableSubject({
  condition,
  machineId,
}: Pick<ActiveAlert, "condition" | "machineId">) {
  if (!isCondition(condition)) {
    return null;
  }

  const { about } = alertConditions[condition];

  return {
    condition,
    about: machineId === null && machineSubjects.includes(about) ? null : about,
  };
}
