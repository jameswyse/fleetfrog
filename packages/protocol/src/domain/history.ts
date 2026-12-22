import { Schema } from "effect";

import { Count } from "./count.ts";
import { MachineId } from "./machine.ts";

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

const eventId = Schema.String.check(Schema.isPattern(/^[1-9][0-9]{0,18}$/));

const sessionCursor = Schema.String.check(
  Schema.isPattern(
    /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)?\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
  ),
);

const matchCursor = Schema.String.check(
  Schema.isPattern(
    /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)?\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/\d{1,10}$/,
  ),
);

const ordinal = Count.check(Schema.isLessThanOrEqualTo(2147483647));
const offset = Count.check(Schema.isLessThanOrEqualTo(67108864));

export const minSearchLength = 3;

const longEnough = Schema.String.check(Schema.isMinCodePoints(minSearchLength));
export const isLongEnoughToSearch = Schema.is(longEnough);

const phrase = longEnough.check(
  Schema.isMaxLength(4096),
  Schema.makeFilter((s) => s.isWellFormed() && !s.includes("\0")),
);

const instant = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  Schema.makeFilter((value) => !Number.isNaN(Date.parse(value))),
);

const listed = {
  subagents: Schema.optionalKey(Schema.Boolean),
  from: Schema.optionalKey(instant),
  to: Schema.optionalKey(instant),
  text: Schema.optionalKey(phrase),
};

const chosen = <Item extends Schema.Top>(item: Item, most: number) =>
  Schema.optionalKey(Schema.NonEmptyArray(item).check(Schema.isMaxLength(most)));

export const windowSize = 8192;
export const eventsPerWindow = 20;

export const BodyWindow = Schema.Struct({
  ordinal,
  offset,
});

export const validSessionWindow = (read: {
  readonly window?: typeof BodyWindow.Type | "latest";
  readonly from?: number;
}) => read.window !== "latest" || read.from === undefined;

export const HistoryRead = Schema.TaggedUnion({
  Sessions: {
    ...listed,
    projects: chosen(Schema.NullOr(ProjectId), 2000),
    machines: chosen(MachineId, 256),
    tools: chosen(HistoryTool, HistoryTool.literals.length),
    before: Schema.optionalKey(sessionCursor),
  },
  SessionCounts: listed,
  Outline: { session: SessionId },
  Conversation: { session: SessionId, from: ordinal },
  Event: { session: SessionId, ordinal, offset },
  Search: {
    text: phrase,
    project: Schema.optionalKey(ProjectId),
    session: Schema.optionalKey(SessionId),
    before: Schema.optionalKey(matchCursor),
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
  id: eventId,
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

const about = {
  startedAt: common.at,
  activeAt: common.at,
  folder: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  reply: Schema.NullOr(Schema.String),
  subagent: Schema.NullOr(SubagentId),
  parent: Schema.NullOr(SessionId),
};

export const SearchResults = Schema.Struct({
  hits: Schema.Array(Hit),
  before: Schema.NullOr(matchCursor),
});

export const SessionList = Schema.Struct({
  sessions: Schema.Array(
    Schema.Struct({
      ...Session.fields,
      ...about,
      session: SessionId,
      prompts: Count,
      match: Schema.optionalKey(
        Schema.Struct({ ordinal, kind: Schema.String, offset, snippet: Schema.String }),
      ),
    }),
  ),
  before: Schema.NullOr(sessionCursor),
});
export type ListedSession = (typeof SessionList.Type.sessions)[number];

export const SessionCounts = Schema.NullOr(
  Schema.Array(
    Schema.Struct({
      project: Session.fields.project,
      machine: Schema.String,
      tool: HistoryTool,
      sessions: Count,
    }),
  ),
);
export type SessionCounts = typeof SessionCounts.Type;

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

export const SessionOutline = Schema.Struct({
  session: Schema.Struct({
    ...SessionPage.fields.session.fields,
    ...about,
    repository: Schema.NullOr(Schema.String),
  }),
  tokens: Schema.NullOr(Schema.Struct({ known: Count, complete: Schema.Boolean })),
  prompts: Schema.Array(Schema.Struct({ ordinal, text: Schema.String })),
  subagents: Schema.Array(
    Schema.Struct({
      session: SessionId,
      title: about.title,
      startedAt: about.startedAt,
      prompts: Count,
    }),
  ),
});
export type SessionOutline = typeof SessionOutline.Type;

export const ConversationEntry = Schema.Union([
  Schema.Struct({
    ordinal,
    kind: Schema.Literals(["user", "assistant"]),
    at: common.at,
    model: common.model,
    text: Schema.String,
    length: Count,
  }),
  Schema.Struct({
    ordinal,
    kind: Schema.Literal("call"),
    name: identifier,
    summary: Schema.String,
    result: Schema.NullOr(ordinal),
  }),
  Schema.Struct({ ordinal, kind: Schema.Literals(["setup", "result"]) }),
]);
export type ConversationEntry = typeof ConversationEntry.Type;

export const ConversationPage = Schema.Struct({
  entries: Schema.Array(ConversationEntry),
  next: Schema.NullOr(ordinal),
});

export const EventBody = Schema.Struct({
  kind: Schema.String,
  body: Schema.String,
  length: Count,
  executorCalls: Schema.optionalKey(Schema.NonEmptyArray(ExecutorCallId)),
});
export type EventBody = typeof EventBody.Type;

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
