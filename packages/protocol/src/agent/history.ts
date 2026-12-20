import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { SessionId } from "../domain/history.ts";
import { UserId } from "../domain/user.ts";

const Id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
export const SourceId = Id.pipe(Schema.brand("HistorySourceId"));

export const HistorySource = Schema.Struct({
  owner: UserId,
  account: Schema.String,
  project: Id,
  folder: Schema.NonEmptyString,
  conflicts: Schema.Array(Schema.String),
});
export type HistorySource = typeof HistorySource.Type;

export const HistoryKey = Schema.Struct({
  version: Schema.Literal(2),
  source: SourceId,
  session: SessionId,
});
export type HistoryKey = typeof HistoryKey.Type;

export const HistoryPosition = Schema.Struct({
  pieces: Count,
  chain: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{64})?$/)),
});
export type HistoryPosition = typeof HistoryPosition.Type;

export const HistoryBatch = Schema.Struct({
  ...HistoryKey.fields,
  position: HistoryPosition,
  target: Count.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 })),
  pieces: Schema.NonEmptyArray(Schema.NonEmptyString.check(Schema.isMaxLength(4096))).check(
    Schema.isMaxLength(64),
  ),
});
export type HistoryBatch = typeof HistoryBatch.Type;

export const HistoryReply = Schema.TaggedUnion({
  Position: { position: HistoryPosition },
  Held: {},
  Denied: {},
  Unavailable: {},
});
export type HistoryReply = typeof HistoryReply.Type;
