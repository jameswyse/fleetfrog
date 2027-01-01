import { Schema } from "effect";

import { Amount } from "./count.ts";
import { FilesystemDisk } from "./disk.ts";
import { MachineId } from "./machine.ts";
import { maximumReportedItems, ReportedList, ReportedText } from "./reported.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

export const DiskUseKind = Schema.Literals([
  "repositories",
  "rebuildable",
  "sessions",
  "containers",
  "package-caches",
  "trash",
  "archive",
]);
export type DiskUseKind = typeof DiskUseKind.Type;

const maximumLargeItems = 50;

export const DiskUsePart = Schema.Struct({ name: ReportedText, bytes: Amount });
export type DiskUsePart = typeof DiskUsePart.Type;

export const DiskUseGroup = Schema.Struct({
  kind: DiskUseKind,
  bytes: Amount,
  incomplete: Schema.Boolean,
  parts: ReportedList(DiskUsePart),
});
export type DiskUseGroup = typeof DiskUseGroup.Type;

const MeasuredTarget = Schema.Struct({
  buildStamp: Schema.optionalKey(ReportedText),
  repositoryKey: RepositoryKey,
  folderId: ReportedText,
  branch: Schema.NullOr(ReportedText),
  commit: ReportedText,
});

export const CleanupTarget = Schema.Struct({
  ...MeasuredTarget.fields,
  reviewedIgnoredStamp: Schema.optionalKey(ReportedText),
});
export type CleanupTarget = typeof CleanupTarget.Type;

export const BuildFolder = Schema.Struct({
  path: Schema.NonEmptyString,
  stamp: Schema.NonEmptyString,
});

export const CheckoutDiskUse = Schema.Struct({
  rebuildableFolders: Schema.optionalKey(ReportedList(BuildFolder, maximumReportedItems + 1)),
  cleanup: Schema.optionalKey(MeasuredTarget),
  path: ReportedText,
  bytes: Amount,
  rebuildableBytes: Amount,
  privateBytes: Schema.optionalKey(Amount),
  privateRebuildableBytes: Schema.optionalKey(Amount),
  changedAt: Schema.NullOr(Schema.DateTimeUtc),
  incomplete: Schema.Boolean,
});
export type CheckoutDiskUse = typeof CheckoutDiskUse.Type;

export const CopySizes = Schema.Struct({
  machineId: MachineId,
  measuredAt: Schema.DateTimeUtc,
  checkouts: ReportedList(CheckoutDiskUse),
});
export type CopySizes = typeof CopySizes.Type;

export const CopyScan = Schema.TaggedUnion({
  Measured: { ...CopySizes.fields, incomplete: Schema.Boolean },
  Failed: { message: Schema.String },
});
export type CopyScan = typeof CopyScan.Type;

export const LargeItem = Schema.Struct({
  path: ReportedText,
  kind: Schema.Literals(["folder", "rebuildable", "temporary"]),
  bytes: Amount,
  incomplete: Schema.Boolean,
});
export type LargeItem = typeof LargeItem.Type;

export const DiskUse = Schema.Struct({
  measuredAt: Schema.DateTimeUtc,
  disk: FilesystemDisk,
  sharesBlocks: Schema.Boolean,
  groups: ReportedList(DiskUseGroup),
  checkouts: ReportedList(CheckoutDiskUse),
  largeItems: Schema.optionalKey(
    Schema.Struct({
      items: ReportedList(LargeItem, maximumLargeItems),
      completeAboveBytes: Schema.optionalKey(Amount),
    }),
  ),
  localSnapshots: Schema.optionalKey(Amount),
});
export type DiskUse = typeof DiskUse.Type;

export const DiskUseResult = Schema.TaggedUnion({
  Measured: { use: DiskUse },
  Failed: { message: ReportedText },
});
export type DiskUseResult = typeof DiskUseResult.Type;

export const DiskMeasurement = Schema.TaggedUnion({
  Idle: {},
  Measuring: { startedAt: Schema.DateTimeUtc },
  Failed: { message: Schema.String },
});
export type DiskMeasurement = typeof DiskMeasurement.Type;

export const DiskUseState = Schema.Struct({
  latest: Schema.NullOr(DiskUse),
  measurement: DiskMeasurement,
});
export type DiskUseState = typeof DiskUseState.Type;
