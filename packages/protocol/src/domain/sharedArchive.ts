import { Schema } from "effect";

import { Count } from "./count.ts";
import { MachineId } from "./machine.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

const Id = Schema.String.check(Schema.isUUID());
const Digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const ArchiveReview = Schema.Struct({
  beforeBytes: Count,
  keptBytes: Count,
  files: Count,
  excluded: Schema.Array(Schema.String),
  kept: Schema.Array(Schema.String),
  fingerprint: Digest,
});
export type ArchiveReview = typeof ArchiveReview.Type;

export const SharedRecord = Schema.Struct({
  id: Id,
  share: Id,
  originalPath: Schema.NonEmptyString,
  archivedAt: Schema.DateTimeUtcFromString,
  review: ArchiveReview,
  filesHash: Digest,
  bundleHash: Digest,
  storedBytes: Count,
});
export type SharedRecord = typeof SharedRecord.Type;

export const SharedInspection = Schema.TaggedStruct("SharedArchive", {
  share: Id,
  review: Schema.NullOr(ArchiveReview),
});
export type SharedInspection = typeof SharedInspection.Type;

export const SharedArchiveEntry = Schema.Struct({
  record: SharedRecord,
  sourceId: MachineId,
  sourceName: Schema.String,
  repositoryKey: Schema.optionalKey(RepositoryKey),
  deleting: Schema.optionalKey(Schema.Boolean),
});

export const SharedArchivePage = Schema.TaggedUnion({
  Available: {
    share: Id,
    review: Schema.NullOr(ArchiveReview),
    entries: Schema.Array(SharedArchiveEntry),
  },
  Failed: { message: Schema.String },
});
export type SharedArchivePage = typeof SharedArchivePage.Type;
