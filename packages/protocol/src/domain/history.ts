import { Schema } from "effect";

import { Count } from "./count.ts";

export const HistoryTool = Schema.Literals(["codex", "claude-code"]);
export type HistoryTool = typeof HistoryTool.Type;

export const CollectionCounts = Schema.Struct({
  tool: HistoryTool,
  found: Count,
  collected: Count,
});
export type CollectionCounts = typeof CollectionCounts.Type;

const uuid = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
export const SessionId = uuid.pipe(Schema.brand("HistorySessionId"));
export const NativeSessionId = uuid.pipe(Schema.brand("NativeSessionId"));

const identifier = Schema.NonEmptyString.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^[a-zA-Z0-9_.:/-]+$/),
);

export const SubagentId = identifier.pipe(Schema.brand("SubagentId"));

export const Speed = Schema.Literals(["standard", "fast", "ultrafast"]);
export type Speed = typeof Speed.Type;

const text = Schema.String.check(Schema.makeFilter((s) => s.isWellFormed() && !s.includes("\0")));

const Counts = Schema.Struct({
  input: Count,
  output: Count,
  cached: Schema.NullOr(Count),
  reasoning: Schema.NullOr(Count),
  cacheWrite: Schema.optionalKey(Schema.NullOr(Count)),
});
export type Counts = typeof Counts.Type;

const common = {
  at: Schema.NullOr(text.check(Schema.isMaxLength(64))),
  model: Schema.NullOr(identifier),
  turn: Schema.NullOr(identifier),
};

export const Usage = Schema.Struct({
  ...common,
  kind: Schema.Literal("usage"),
  request: Schema.NullOr(identifier),
  speed: Schema.optionalKey(Schema.NullOr(Speed)),
  claude: Schema.optionalKey(
    Schema.Struct({
      message: Schema.NullOr(identifier),
      uncached: Schema.NullOr(Count),
      cached: Schema.NullOr(Count),
      cacheWrite: Schema.NullOr(Count),
      cacheWriteHour: Schema.optionalKey(Schema.NullOr(Count)),
      output: Schema.NullOr(Count),
      reasoning: Schema.NullOr(Count),
      advisor: Schema.optionalKey(Count),
    }),
  ),
  last: Schema.NullOr(Counts),
  total: Schema.NullOr(Counts),
});
export type Usage = typeof Usage.Type;

export const Event = Schema.Union([
  Schema.Struct({
    ...common,
    kind: Schema.Literals(["session", "context", "user", "assistant", "developer", "system"]),
    body: text,
  }),
  Schema.Struct({
    ...common,
    kind: Schema.Literal("call"),
    call: identifier,
    name: identifier,
    body: text,
  }),
  Schema.Struct({ ...common, kind: Schema.Literal("result"), call: identifier, body: text }),
  Schema.Struct({ ...common, kind: Schema.Literals(["gap", "notice"]) }),
  Usage,
]);
export type Event = typeof Event.Type;

export const ProjectId = uuid;

const cursor = Schema.String.check(
  Schema.isPattern(/^[1-9][0-9]{0,18}$/),
  Schema.makeFilter((value) => value.length < 19 || value <= "9223372036854775807"),
);

const sessionCursor = Schema.String.check(
  Schema.isPattern(/^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)?\/[0-9a-f-]{36}$/),
);

const ordinal = Count.check(Schema.isLessThanOrEqualTo(2147483647));

export const windowSize = 8192;
export const eventsPerWindow = 20;

export const BodyWindow = Schema.Struct({
  ordinal,
  offset: Count.check(Schema.isLessThanOrEqualTo(67108864)),
});

export const validSessionWindow = (read: {
  readonly window?: typeof BodyWindow.Type | "latest";
  readonly from?: number;
}) => read.window !== "latest" || read.from === undefined;

export const HistoryRead = Schema.TaggedUnion({
  Sessions: {
    project: Schema.optionalKey(ProjectId),
    before: Schema.optionalKey(sessionCursor),
  },
  Search: {
    text: Schema.NonEmptyString.check(
      Schema.isMaxLength(4096),
      Schema.makeFilter((s) => s.isWellFormed() && !s.includes("\0")),
    ),
    project: Schema.optionalKey(ProjectId),
    before: Schema.optionalKey(cursor),
  },
  Usage: { project: Schema.optionalKey(ProjectId) },
  Session: {
    session: SessionId,
    window: Schema.optionalKey(Schema.Union([BodyWindow, Schema.Literal("latest")])),
    from: Schema.optionalKey(ordinal),
  },
}).check(Schema.makeFilter((read) => read._tag !== "Session" || validSessionWindow(read)));
export type HistoryRead = typeof HistoryRead.Type;

const Hit = Schema.Struct({
  id: cursor,
  tool: HistoryTool,
  project: Schema.NullOr(ProjectId),
  session: SessionId,
  ordinal: Count,
  kind: Schema.String,
  offset: Count,
  snippet: Schema.String,
  incomplete: Schema.Boolean,
});

const Session = Schema.Struct({
  tool: HistoryTool,
  project: Schema.NullOr(ProjectId),
  machine: Schema.String,
  events: Count,
  incomplete: Schema.Boolean,
});

export const SearchResults = Schema.Struct({
  hits: Schema.Array(Hit),
  before: Schema.NullOr(cursor),
});

export const SessionList = Schema.Struct({
  sessions: Schema.Array(
    Schema.Struct({
      ...Session.fields,
      session: SessionId,
      startedAt: common.at,
      folder: Schema.NullOr(Schema.String),
      preview: Schema.NullOr(Schema.String),
    }),
  ),
  before: Schema.NullOr(sessionCursor),
});

export const ExecutorCallId = Schema.String.check(
  Schema.isPattern(/^call_[0-9a-hjkmnp-tv-z]{14}$/u),
).pipe(Schema.brand("ExecutorCallId"));

export const SessionPage = Schema.Struct({
  session: Schema.Struct({
    ...Session.fields,
    matchedProject: Schema.NullOr(ProjectId),
    requiredProjects: Schema.Array(ProjectId),
    nativeSession: NativeSessionId,
  }),
  reported: Schema.Boolean,
  events: Schema.Array(
    Schema.Struct({
      ordinal: Count,
      event: Event,
      length: Schema.optionalKey(Count),
      executorCalls: Schema.optionalKey(Schema.NonEmptyArray(ExecutorCallId)),
      counterpart: Schema.optionalKey(
        Schema.Union([ordinal, Schema.Literals(["missing", "ambiguous"])]),
      ),
    }),
  ),
  usage: Schema.Struct({ ...Counts.fields, unresolved: Count }),
  from: Schema.NullOr(ordinal),
});

const tokenTotals = { input: Schema.NullOr(Count), output: Schema.NullOr(Count) };

export const ModelUsage = Schema.Struct({
  model: Usage.fields.model,
  ...tokenTotals,
});
export type ModelUsage = typeof ModelUsage.Type;

export const ProjectUsage = Schema.Struct({
  ...SessionPage.fields.usage.fields,
  ...tokenTotals,
  byModel: Schema.Array(ModelUsage),
  project: Schema.NullOr(ProjectId),
  sessions: Count,
  unknown: Count,
  unknownCached: Count,
  unknownReasoning: Count,
  incomplete: Count,
});
export type ProjectUsage = typeof ProjectUsage.Type;
