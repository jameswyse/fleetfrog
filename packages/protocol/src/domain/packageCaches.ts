import { Schema } from "effect";

import { Count } from "./count.ts";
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
  Cleaned: {},
  Skipped: { message: text },
  Failed: { message: text },
});
export type PackageCacheResult = typeof PackageCacheResult.Type;
