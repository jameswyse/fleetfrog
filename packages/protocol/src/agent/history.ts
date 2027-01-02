import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { HistoryTool, NativeSessionId, SubagentId } from "../domain/history.ts";
import { RepositoryIdentity } from "../domain/repositoryIdentity.ts";
import { SessionActivity } from "../domain/sessionActivity.ts";

const recording = {
  session: NativeSessionId,
  subagent: Schema.NullOr(SubagentId),
};

const collected = { version: Schema.Literal(4), tool: HistoryTool };

export const HistoryKeys = Schema.Struct({
  ...collected,
  sessions: Schema.NonEmptyArray(Schema.Struct(recording)).check(Schema.isMaxLength(256)),
});
export type HistoryKeys = typeof HistoryKeys.Type;

export const SessionTitles = Schema.Struct({
  tool: HistoryTool,
  titles: Schema.NonEmptyArray(
    Schema.Struct({
      session: NativeSessionId,
      title: Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(500))),
    }),
  ).check(Schema.isMaxLength(256)),
});
export type SessionTitles = typeof SessionTitles.Type;

export const MissingSessions = Schema.Struct({
  tool: HistoryTool,
  missing: Schema.Array(Schema.Struct(recording)).check(Schema.isMaxLength(256)),
});
export type MissingSessions = typeof MissingSessions.Type;

export const AwaitedSessions = Schema.Struct({
  awaited: Schema.Array(Schema.Struct(recording)),
});
export type AwaitedSessions = typeof AwaitedSessions.Type;

export const HistoryPosition = Schema.Struct({
  pieces: Count,
  chain: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{64})?$/)),
});
export type HistoryPosition = typeof HistoryPosition.Type;

export const HistoryOrigin = Schema.Struct({
  folder: Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(4096))),
  repository: Schema.NullOr(RepositoryIdentity),
  parent: Schema.NullOr(NativeSessionId),
  forkedFrom: Schema.NullOr(NativeSessionId),
});
export type HistoryOrigin = typeof HistoryOrigin.Type;

const ordinal = Count.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 }));

const batch = {
  ...collected,
  ...recording,
  target: ordinal,
  pieces: Schema.NonEmptyArray(Schema.NonEmptyString.check(Schema.isMaxLength(4096))).check(
    Schema.isMaxLength(2048),
  ),
};

export const HistoryBatch = Schema.TaggedUnion({
  Start: { ...batch, origin: HistoryOrigin },
  Continue: { ...batch, position: HistoryPosition },
});
export type HistoryBatch = typeof HistoryBatch.Type;

export const ActivityPosition = Schema.Struct({
  reader: Count.check(Schema.isLessThanOrEqualTo(32767)),
  events: Count.check(Schema.isLessThanOrEqualTo(2147483647)),
  rows: Count.check(Schema.isLessThanOrEqualTo(2147483647)),
  chain: Schema.String.check(Schema.isPattern(/^(?:[a-f0-9]{32})?$/)),
});
export type ActivityPosition = typeof ActivityPosition.Type;

export const HistoryActivity = Schema.Struct({
  ...collected,
  ...recording,
  transcript: HistoryPosition,
  from: ActivityPosition,
  to: ActivityPosition,
  rows: Schema.Array(SessionActivity).check(Schema.isMaxLength(2000)),
});
export type HistoryActivity = typeof HistoryActivity.Type;

export const eventVersion = 3;

export const HistoryPositions = Schema.TaggedUnion({
  Positions: {
    positions: Schema.Array(Schema.NullOr(HistoryPosition)),
    activity: Schema.optionalKey(Schema.Array(Schema.NullOr(ActivityPosition))),
    events: Schema.optionalKey(Count),
  },
  Denied: {},
  Unavailable: {},
});
export type HistoryPositions = typeof HistoryPositions.Type;

export const HistoryReply = Schema.TaggedUnion({
  Position: { position: HistoryPosition },
  Held: {},
  Denied: {},
  Unavailable: {},
});
export type HistoryReply = typeof HistoryReply.Type;

export const HistoryActivityReply = Schema.TaggedUnion({
  Position: { position: ActivityPosition },
  Held: {},
  Denied: {},
  Unavailable: {},
});
export type HistoryActivityReply = typeof HistoryActivityReply.Type;
