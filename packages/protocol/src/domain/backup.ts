import { Schema, Struct } from "effect";

import { Count } from "./count.ts";
import { TimeZoneName } from "./usage.ts";
import { isHttpUrl } from "./user.ts";

function isBareAddress(address: string) {
  const { pathname, search, hash, username, password } = new URL(address);

  return pathname === "/" && [search, hash, username, password].every((part) => part === "");
}

const Endpoint = Schema.Trim.check(
  Schema.makeFilter((address) => isHttpUrl(address) || "must be an http:// or https:// address"),
  Schema.makeFilter(
    (address) => !isHttpUrl(address) || isBareAddress(address) || "must end after the host or port",
  ),
);

const Required = Schema.Trim.check(Schema.isMinLength(1));

const Bucket = Schema.Trim.check(
  Schema.isPattern(/^[\w][\w.-]{1,254}$/, { expected: "a bucket name" }),
);

const Folder = Schema.Trim.check(
  Schema.isPattern(/^(?!\.{1,2}(?:\/|$))[\w.-]+(?:\/(?!\.{1,2}(?:\/|$))[\w.-]+)*$/, {
    expected: "folder names with letters, numbers, dots, dashes and underscores",
  }),
);

export const backupsKept = {
  keep: { minimum: 1, maximum: 365 },
  keepDaily: { minimum: 0, maximum: 365 },
  keepWeekly: { minimum: 0, maximum: 365 },
  keepMonthly: { minimum: 0, maximum: 365 },
  keepYearly: { minimum: 0, maximum: 50 },
} as const;

const kept = (period: keyof typeof backupsKept) =>
  Schema.Int.check(Schema.isBetween(backupsKept[period]));

export const BackupRetention = Schema.Struct({
  keep: kept("keep"),
  keepDaily: kept("keepDaily"),
  keepWeekly: kept("keepWeekly"),
  keepMonthly: kept("keepMonthly"),
  keepYearly: kept("keepYearly"),
});
export type BackupRetention = typeof BackupRetention.Type;

export const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

const week = 7 * 24;

export const hoursBetweenBackups = {
  "6 hours": 6,
  "12 hours": 12,
  day: 24,
  Monday: week,
  Tuesday: week,
  Wednesday: week,
  Thursday: week,
  Friday: week,
  Saturday: week,
  Sunday: week,
} as const;

export const BackupFrequency = Schema.Literals(Struct.keys(hoursBetweenBackups));
export type BackupFrequency = typeof BackupFrequency.Type;

export const BackupSchedule = Schema.Struct({
  every: BackupFrequency,
  hour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  timeZone: TimeZoneName,
});
export type BackupSchedule = typeof BackupSchedule.Type;

export const BackupPolicy = Schema.Struct({ ...BackupSchedule.fields, ...BackupRetention.fields });
export type BackupPolicy = typeof BackupPolicy.Type;

export const BackupVolume = Schema.Struct({
  volume: Schema.String.check(Schema.isUUID()),
  type: Schema.String,
  identity: Schema.String,
});
export type BackupVolume = typeof BackupVolume.Type;

export const BackupSettings = Schema.Struct({
  endpoint: Endpoint,
  region: Required,
  bucket: Bucket,
  folder: Schema.NullOr(Folder),
  accessKeyId: Required,
  secretAccessKey: Schema.String.check(Schema.isMinLength(1)),
  ...BackupSchedule.fields,
  ...BackupRetention.fields,
});
export type BackupSettings = typeof BackupSettings.Type;

export const BackupField = Schema.Literals(Struct.keys(BackupSettings.fields));
export type BackupField = typeof BackupField.Type;

export const BackupInput = Schema.Struct({
  ...BackupSettings.fields,
  secretAccessKey: Schema.NullOr(BackupSettings.fields.secretAccessKey),
});
export type BackupInput = typeof BackupInput.Type;

export const BackupSummary = BackupSettings.mapFields(Struct.omit(["secretAccessKey"]));
export type BackupSummary = typeof BackupSummary.Type;

export const BackupFailure = Schema.Struct({ at: Schema.DateTimeUtc, reason: Schema.String });

export const BackupProgress = Schema.Struct({
  running: Schema.NullOr(
    Schema.Struct({ startedAt: Schema.DateTimeUtc, sent: Count, checking: Schema.Boolean }),
  ),
  checked: Schema.NullOr(Schema.Struct({ at: Schema.DateTimeUtc })),
  finished: Schema.NullOr(Schema.Struct({ at: Schema.DateTimeUtc, bytes: Count })),
  failed: Schema.NullOr(BackupFailure),
  next: Schema.NullOr(Schema.DateTimeUtc),
});
export type BackupProgress = typeof BackupProgress.Type;

export const BackupStatus = Schema.Struct({
  ...BackupProgress.fields,
  settings: Schema.NullOr(BackupSummary),
  savedPolicy: Schema.optionalKey(BackupPolicy),
  encrypted: Schema.Boolean,
  mounted: Schema.optional(
    Schema.Struct({ ...BackupProgress.fields, drive: BackupVolume, policy: BackupPolicy }),
  ),
});
export type BackupStatus = typeof BackupStatus.Type;
