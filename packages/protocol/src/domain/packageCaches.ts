import { Schema } from "effect";

import { Count } from "./count.ts";
import { MachineId } from "./machine.ts";
import { maximumReportedText } from "./reported.ts";

export const PackageTool = Schema.Literals(["pnpm", "go"]);
export type PackageTool = typeof PackageTool.Type;

const text = Schema.String.check(Schema.isMaxLength(maximumReportedText));
export const CacheStamp = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const PackageCache = Schema.Struct({
  tool: PackageTool,
  version: text,
  path: text,
  otherPaths: Schema.Array(text).check(Schema.isMaxLength(2)),
  bytes: Count,
  stamp: CacheStamp,
  blocked: Schema.optionalKey(text),
});
export type PackageCache = typeof PackageCache.Type;

export const PackageCacheResult = Schema.TaggedUnion({
  Measured: { caches: Schema.Array(PackageCache).check(Schema.isMaxLength(2)) },
  Cleaned: { nowBytes: Schema.optionalKey(Count) },
  Skipped: { message: text, nowBytes: Schema.optionalKey(Count) },
  Failed: { message: text },
});
export type PackageCacheResult = typeof PackageCacheResult.Type;

export const CacheCleanupResult = Schema.Union([
  PackageCacheResult.cases.Cleaned,
  PackageCacheResult.cases.Skipped,
  PackageCacheResult.cases.Failed,
  Schema.TaggedStruct("Unknown", { message: text }),
]);
export type CacheCleanupResult = typeof CacheCleanupResult.Type;

export const CacheReport = Schema.Struct({
  beforeBytes: Count,
  result: CacheCleanupResult,
});

export const CacheChoice = Schema.Struct({
  machine: MachineId,
  tool: PackageTool,
  stamp: CacheStamp,
});
export type CacheChoice = typeof CacheChoice.Type;

export const CacheSelection = Schema.Struct({
  machine: MachineId,
  cache: PackageCache,
  sessionId: Schema.String,
});
export type CacheSelection = typeof CacheSelection.Type;

export const cacheName = (tool: PackageTool) => (tool === "pnpm" ? "pnpm store" : "Go build cache");
