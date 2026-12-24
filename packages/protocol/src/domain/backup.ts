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

export const backupsKept = { fewest: 1, most: 365 };

const Kept = Schema.Int.check(
  Schema.isBetween({ minimum: backupsKept.fewest, maximum: backupsKept.most }),
);

export const BackupSchedule = Schema.Struct({
  hour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  timeZone: TimeZoneName,
});
export type BackupSchedule = typeof BackupSchedule.Type;

export const BackupSettings = Schema.Struct({
  endpoint: Endpoint,
  region: Required,
  bucket: Bucket,
  folder: Schema.NullOr(Folder),
  accessKeyId: Required,
  secretAccessKey: Schema.String.check(Schema.isMinLength(1)),
  ...BackupSchedule.fields,
  keep: Kept,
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

export const BackupStatus = Schema.Struct({
  settings: Schema.NullOr(BackupSummary),
  running: Schema.NullOr(Schema.Struct({ startedAt: Schema.DateTimeUtc, sent: Count })),
  finished: Schema.NullOr(Schema.Struct({ at: Schema.DateTimeUtc, bytes: Count })),
  failed: Schema.NullOr(BackupFailure),
  next: Schema.NullOr(Schema.DateTimeUtc),
});
export type BackupStatus = typeof BackupStatus.Type;
