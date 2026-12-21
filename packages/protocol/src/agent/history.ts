import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { HistoryTool, NativeSessionId, SourceId } from "../domain/history.ts";
import { UserId } from "../domain/user.ts";

const Id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
export { SourceId };

export const HistorySourceRequest = Schema.Struct({
  source: SourceId,
  version: Schema.optionalKey(Schema.Literal(3)),
});

export const HistorySource = Schema.Struct({
  owner: UserId,
  tool: HistoryTool,
  account: Schema.String,
  project: Id,
  folder: Schema.NonEmptyString,
  conflicts: Schema.Array(Schema.String),
});
export type HistorySource = typeof HistorySource.Type;

const recording = { source: SourceId, session: NativeSessionId };
const codex = { ...recording, version: Schema.Literal(2) };
const claude = { ...recording, version: Schema.Literal(3), tool: Schema.Literal("claude-code") };

export const HistoryKey = Schema.Union([Schema.Struct(codex), Schema.Struct(claude)]);
export type HistoryKey = typeof HistoryKey.Type;

export const HistoryPosition = Schema.Struct({
  pieces: Count,
  chain: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{64})?$/)),
});
export type HistoryPosition = typeof HistoryPosition.Type;

const batch = {
  position: HistoryPosition,
  target: Count.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 })),
  pieces: Schema.NonEmptyArray(Schema.NonEmptyString.check(Schema.isMaxLength(4096))).check(
    Schema.isMaxLength(64),
  ),
};

export const HistoryBatch = Schema.Union([
  Schema.Struct({ ...codex, ...batch }),
  Schema.Struct({ ...claude, ...batch }),
]);
export type HistoryBatch = typeof HistoryBatch.Type;

export const HistoryReply = Schema.TaggedUnion({
  Position: { position: HistoryPosition },
  Held: {},
  Denied: {},
  Unavailable: {},
});
export type HistoryReply = typeof HistoryReply.Type;
