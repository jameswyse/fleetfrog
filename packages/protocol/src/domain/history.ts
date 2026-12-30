import { Schema, Struct } from "effect";

import { replyName } from "#replyName";

import { Amount, Count } from "./count.ts";
import { MachineId, Share } from "./machine.ts";
import { isStorableText } from "./storableText.ts";

export const HistoryTool = Schema.Literals([
  "codex",
  "claude-code",
  "deepseek",
  "grok-build",
  "pi",
  "opencode",
  "kimi-code",
  "antigravity",
  "zcode",
]);
export type HistoryTool = typeof HistoryTool.Type;

export const HistoryToolName = replyName(HistoryTool);

export const CollectionCounts = Schema.Struct({
  tool: HistoryToolName,
  found: Count,
  collected: Count,
});
export type CollectionCounts = typeof CollectionCounts.Type;

const uuid = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
export const SessionId = uuid.pipe(Schema.brand("HistorySessionId"));
export const NativeSessionId = uuid.pipe(Schema.brand("NativeSessionId"));

export const identifier = Schema.NonEmptyString.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^[a-zA-Z0-9_.:/-]+$/, {
    expected: "a name made of letters, numbers and any of _ . : / -",
  }),
);

export const SubagentId = identifier.pipe(Schema.brand("SubagentId"));

export const Speed = Schema.Literals(["standard", "fast", "ultrafast"]);
export type Speed = typeof Speed.Type;

const text = Schema.String.check(isStorableText);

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

const ResponseCounts = Schema.Struct({
  message: Schema.NullOr(identifier),
  uncached: Schema.NullOr(Count),
  cached: Schema.NullOr(Count),
  cacheWrite: Schema.NullOr(Count),
  cacheWriteHour: Schema.optionalKey(Schema.NullOr(Count)),
  output: Schema.NullOr(Count),
  reasoning: Schema.NullOr(Count),
  advisor: Schema.optionalKey(Count),
  sidechain: Schema.optionalKey(Schema.Literal(true)),
  startedAt: Schema.optionalKey(text.check(Schema.isMaxLength(64))),
});

export const Usage = Schema.Struct({
  ...common,
  kind: Schema.Literal("usage"),
  request: Schema.NullOr(identifier),
  speed: Schema.optionalKey(Schema.NullOr(replyName(Speed))),
  claude: Schema.optionalKey(ResponseCounts),
  response: Schema.optionalKey(ResponseCounts),
  responseId: Schema.optionalKey(identifier),
  background: Schema.optionalKey(Schema.Literal(true)),
  last: Schema.NullOr(Counts),
  total: Schema.NullOr(Counts),
});
export type Usage = typeof Usage.Type;

export const ToolCall = Schema.Struct({
  ...common,
  kind: Schema.Literal("call"),
  call: identifier,
  name: identifier,
  body: text,
});

export const Event = Schema.Union([
  Schema.Struct({
    ...common,
    kind: Schema.Literal("session"),
    sourceTitle: Schema.optionalKey(text),
    body: text,
  }),
  Schema.Struct({
    ...common,
    kind: Schema.Literals(["context", "user", "assistant", "developer", "system", "compaction"]),
    body: text,
  }),
  ToolCall,
  Schema.Struct({ ...common, kind: Schema.Literal("result"), call: identifier, body: text }),
  Schema.Struct({ ...common, kind: Schema.Literals(["gap", "notice"]) }),
  Usage,
]);
export type Event = typeof Event.Type;

export const ProjectId = uuid;

const fromPreviousPage = { expected: "the before value from the previous page" };

function startsWithRealTime(value: string) {
  const [time = ""] = value.split("/");
  const at = Date.parse(time);

  return (
    time === "" ||
    (!time.startsWith("0000") && !Number.isNaN(at) && new Date(at).toISOString() === time)
  );
}

const cursor = (pattern: RegExp) =>
  Schema.String.check(
    Schema.isPattern(pattern, fromPreviousPage),
    Schema.makeFilter(startsWithRealTime, fromPreviousPage),
  );

const sessionCursor = cursor(
  /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)?\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/(?:words|pending))?$/,
);

export const matchCursor = cursor(
  /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)?\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/\d{1,10}(?:\/(?:words|pending))?$/,
);

export const datedMatchCursor = matchCursor.check(
  Schema.makeFilter(
    (value) => !value.startsWith("/") && !value.endsWith("/words") && !value.endsWith("/pending"),
    fromPreviousPage,
  ),
);

export const ordinal = Count.check(Schema.isLessThanOrEqualTo(2147483647));
const offset = Count.check(Schema.isLessThanOrEqualTo(67108864));

const numbering = Schema.optionalKey(Count);

export const ReportedOrigin = Schema.Struct({
  app: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  machineName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  machine: Schema.NullOr(MachineId),
});
export type ReportedOrigin = typeof ReportedOrigin.Type;

export const SessionSource = Schema.Struct({
  session: SessionId,
  title: Schema.NullOr(Schema.String),
  tool: HistoryToolName,
  machine: Schema.String,
  from: ordinal,
  numbering,
});
export type SessionSource = typeof SessionSource.Type;

export const MessagePlace = Schema.Struct({ session: SessionId, ordinal, numbering: ordinal });
export type MessagePlace = typeof MessagePlace.Type;

const saved = {
  title: Schema.String,
  at: Schema.String,
  source: SessionSource.mapFields(Struct.pick(["session", "from", "numbering"])),
};

export const SessionSave = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("library"),
    item: uuid,
    version: Count,
    versions: Count,
    replaced: Schema.Boolean,
    ...saved,
  }),
  Schema.Struct({
    kind: Schema.Literals(["decision", "result"]),
    project: ProjectId,
    record: uuid,
    confirmed: Schema.Boolean,
    replaced: Schema.Boolean,
    ...saved,
  }),
  Schema.Struct({
    kind: Schema.Literal("update"),
    record: uuid,
    project: ProjectId,
    problem: uuid,
    ...saved,
  }),
  Schema.Struct({
    kind: Schema.Literals(["problem", "fixed"]),
    project: ProjectId,
    problem: uuid,
    ...saved,
  }),
]);
export type SessionSave = typeof SessionSave.Type;

export const minSearchLength = 3;
export const maxSearchLength = 4096;

const longEnough = Schema.String.check(
  Schema.isMinCodePoints(minSearchLength, {
    message: `Search text needs at least ${minSearchLength} characters`,
  }),
);

export const isLongEnoughToSearch = Schema.is(longEnough);

export const phrase = longEnough.check(Schema.isMaxLength(maxSearchLength), isStorableText);

export const instant = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  Schema.makeFilter((value) => !Number.isNaN(Date.parse(value))),
);

export const FilePath = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/[^/\s]\s*$/u, { expected: "a path that ends with a file name" }),
  isStorableText,
);

export const FolderPath = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/^\//u, { expected: "a path that starts with /" }),
  isStorableText,
);

const listed = {
  from: Schema.optionalKey(instant),
  to: Schema.optionalKey(instant),
  activeFrom: Schema.optionalKey(instant),
  activeTo: Schema.optionalKey(instant),
  text: Schema.optionalKey(phrase),
  edited: Schema.optionalKey(FilePath),
  folder: Schema.optionalKey(FolderPath),
  repository: Schema.optionalKey(Schema.String.check(isStorableText)),
};

const chosen = <Item extends Schema.Top>(item: Item, most: number) =>
  Schema.optionalKey(Schema.NonEmptyArray(item).check(Schema.isMaxLength(most)));

export const historyPageSize = 50;

const pageSize = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: historyPageSize })),
);

export const windowSize = 8192;
export const largestWindow = 262_144;
export const eventsPerWindow = 20;

export const BodyWindow = Schema.Struct({
  ordinal,
  offset,
});

export const Speaker = Schema.Literals(["person", "agent", "tool"]);
export type Speaker = typeof Speaker.Type;

export const SessionOrder = Schema.Literals(["active", "started"]);
export type SessionOrder = typeof SessionOrder.Type;

const ListOrder = Schema.Literals([...SessionOrder.literals, "edited"]);
export type ListOrder = typeof ListOrder.Type;

export const HistoryRead = {
  Sessions: Schema.Struct({
    ...listed,
    order: Schema.optionalKey(ListOrder),
    saidBy: Schema.optionalKey(Speaker),
    projects: chosen(Schema.NullOr(ProjectId), 2000),
    machines: chosen(MachineId, 256),
    tools: chosen(HistoryTool, HistoryTool.literals.length),
    startedBy: Schema.optionalKey(Schema.NullOr(SessionId)),
    before: Schema.optionalKey(sessionCursor),
    limit: pageSize,
  }),
  SessionCounts: Schema.Struct(listed),
  RecentSessions: Schema.Struct({ project: ProjectId }),
  Outline: Schema.Struct({ session: SessionId }),
  EditedFiles: Schema.Struct({ session: SessionId }),
  Conversation: Schema.Struct({ session: SessionId, from: ordinal }),
  Event: Schema.Struct({
    session: SessionId,
    ordinal,
    offset,
    size: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: largestWindow })),
    ),
  }),
  PromptTotals: Schema.Struct({ session: SessionId }),
  StartedTotals: Schema.Struct({ session: SessionId }),
  PromptSteps: Schema.Struct({ session: SessionId, at: ordinal }),
  Timeline: Schema.Struct({
    session: SessionId,
    order: Schema.Literals(["cost", "tokens", "duration", "time"]),
    after: Schema.optionalKey(ordinal),
    limit: pageSize,
  }),
  Search: Schema.Struct({
    text: phrase,
    saidBy: Schema.optionalKey(Speaker),
    project: Schema.optionalKey(ProjectId),
    session: Schema.optionalKey(SessionId),
    from: Schema.optionalKey(instant),
    to: Schema.optionalKey(instant),
    order: Schema.optionalKey(Schema.Literal("newest")),
    before: Schema.optionalKey(matchCursor),
    limit: pageSize,
  }),
  SessionMatches: Schema.Struct({ session: SessionId, text: phrase }),
  Session: Schema.Struct({
    session: SessionId,
    window: Schema.optionalKey(BodyWindow),
    from: Schema.optionalKey(ordinal),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: eventsPerWindow })),
    ),
  }),
};
export type HistoryRead = {
  [Name in keyof typeof HistoryRead]: (typeof HistoryRead)[Name]["Type"];
};

const title = Schema.NullOr(Schema.String);

export const StartedBy = Schema.Struct({
  kind: Schema.Literals(["subagent", "app"]),
  session: Schema.NullOr(SessionId),
  title,
});
export type StartedBy = typeof StartedBy.Type;

const lineage = { title, startedBy: Schema.NullOr(StartedBy) };

const latest = Schema.NullOr(SessionId);

const Hit = Schema.Struct({
  ...lineage,
  latest,
  numbering,
  tool: HistoryToolName,
  project: Schema.NullOr(ProjectId),
  machine: Schema.String,
  session: SessionId,
  startedAt: common.at,
  at: Schema.optionalKey(common.at),
  ordinal: Count,
  kind: Schema.String,
  offset: Count,
  snippet: Schema.String,
  word: Schema.optionalKey(Schema.String),
  incomplete: Schema.Boolean,
});

const Session = Schema.Struct({
  tool: HistoryToolName,
  project: Schema.NullOr(ProjectId),
  machine: Schema.String,
  events: Count,
  numbering,
  incomplete: Schema.Boolean,
  ...lineage,
  latest,
  started: Count,
  startedTools: Schema.Array(HistoryToolName),
});

const about = {
  startedAt: common.at,
  activeAt: common.at,
  folder: Schema.NullOr(Schema.String),
  reply: Schema.NullOr(Schema.String),
  subagent: Schema.NullOr(SubagentId),
};

const searchedTo = Schema.optionalKey(Schema.NullOr(Schema.String));

export const SearchResults = Schema.Struct({
  hits: Schema.Array(Hit),
  before: Schema.NullOr(matchCursor),
  searchedTo,
});

export const mostSessionMatches = 10_000;

export const SessionMatches = Schema.Array(
  Schema.Struct({ ordinal, offset, length: Schema.optionalKey(Count) }),
);

export const SessionEdit = Schema.Struct({
  path: Schema.String,
  at: common.at,
  ordinal: Schema.NullOr(ordinal),
});
export type SessionEdit = typeof SessionEdit.Type;

export const mostEditedFiles = 500;

export const EditedFiles = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      inside: Schema.NullOr(Schema.String),
      added: Count,
      removed: Count,
      last: Schema.Struct({
        session: SessionId,
        numbering,
        at: common.at,
        ordinal: Schema.NullOr(ordinal),
      }),
    }),
  ),
  more: Count,
});
export type EditedFiles = typeof EditedFiles.Type;

export const LastCommand = Schema.Struct({
  session: SessionId,
  title: SessionSource.fields.title,
  numbering,
  prompt: ordinal,
  ordinal,
  summary: Schema.String,
});

export const SessionList = Schema.Struct({
  words: Schema.optionalKey(Schema.Boolean),
  sessions: Schema.Array(
    Schema.Struct({
      ...Session.fields,
      ...about,
      session: SessionId,
      conversation: SessionId,
      prompts: Count,
      worked: Count,
      match: Schema.optionalKey(
        Schema.Struct({
          ordinal,
          kind: Schema.String,
          offset,
          snippet: Schema.String,
          word: Schema.optionalKey(Schema.String),
        }),
      ),
      edit: Schema.optionalKey(SessionEdit),
    }),
  ),
  before: Schema.NullOr(sessionCursor),
  searchedTo,
});
export type ListedSession = (typeof SessionList.Type.sessions)[number];

export const SessionCounts = Schema.NullOr(
  Schema.Array(
    Schema.Struct({
      project: Session.fields.project,
      machine: Schema.String,
      tool: HistoryToolName,
      sessions: Count,
      startedAt: Schema.NullOr(Schema.String),
      activeAt: Schema.NullOr(Schema.String),
    }),
  ),
);
export type SessionCounts = typeof SessionCounts.Type;

export const ExecutorCallId = Schema.String.check(
  Schema.isPattern(/^call_[0-9a-hjkmnp-tv-z]{14}$/u),
).pipe(Schema.brand("ExecutorCallId"));

export const TokenCounts = Schema.Struct({
  input: Amount,
  cacheRead: Amount,
  cacheWrite: Amount,
  output: Amount,
  reasoning: Schema.NullOr(Amount),
});
export type TokenCounts = typeof TokenCounts.Type;

export const ToolOutcome = Schema.Literals(["ok", "failed", "denied", "cancelled", "timed-out"]);
export type ToolOutcome = typeof ToolOutcome.Type;

export const ToolFailure = Schema.Struct({
  outcome: ToolOutcome.pick(["failed", "denied", "cancelled", "timed-out"]),
  exitCode: Schema.NullOr(Schema.Int),
  recorded: Schema.optionalKey(Schema.Literal(true)),
  durationMs: Schema.optionalKey(Count),
});
export type ToolFailure = typeof ToolFailure.Type;

export const Compaction = Schema.Struct({
  trigger: Schema.optionalKey(replyName(Schema.Literals(["automatic", "requested"]))),
  before: Schema.optionalKey(Count),
  after: Schema.optionalKey(Count),
});
export type Compaction = typeof Compaction.Type;

export const SessionPage = Schema.Struct({
  session: Schema.Struct({
    ...Session.fields,
    matchedProject: Schema.NullOr(ProjectId),
    requiredProjects: Schema.Array(ProjectId),
    nativeSession: NativeSessionId,
  }),
  events: Schema.Array(
    Schema.Struct({
      ordinal: Count,
      event: Event,
      length: Schema.optionalKey(Count),
      executorCalls: Schema.optionalKey(Schema.NonEmptyArray(ExecutorCallId)),
      counterpart: Schema.optionalKey(
        Schema.Union([ordinal, Schema.Literals(["missing", "ambiguous"])]),
      ),
      failure: Schema.optionalKey(ToolFailure),
      compaction: Schema.optionalKey(Compaction),
    }),
  ),
  usage: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ ...TokenCounts.fields, reported: Schema.Literal(true), unresolved: Count }),
      Schema.Struct({ reported: Schema.Literal(false), unresolved: Count }),
    ]),
  ),
  from: Schema.NullOr(ordinal),
});

export const SessionCost = Schema.Struct({ known: Amount, complete: Schema.Boolean });
export type SessionCost = typeof SessionCost.Type;

export const EventMoves = Schema.Array(
  Schema.Array(Schema.Struct({ from: ordinal, by: Schema.Int.check(Schema.isGreaterThan(0)) })),
);
export type EventMoves = typeof EventMoves.Type;

export const PromptSender = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("agent"),
    app: Schema.String,
    session: Schema.NullOr(Schema.Struct({ session: SessionId, title, tool: HistoryToolName })),
  }),
  Schema.Struct({ kind: Schema.Literal("app"), app: Schema.String }),
]);
export type PromptSender = typeof PromptSender.Type;

export const SessionOutline = Schema.Struct({
  forkedFrom: Schema.optionalKey(Schema.Struct({ session: SessionId, title })),
  session: Schema.Struct({
    ...SessionPage.fields.session.fields,
    ...about,
    repository: Schema.NullOr(Schema.String),
    threadLink: Schema.NullOr(Schema.String),
  }),
  moves: EventMoves,
  tokens: Schema.NullOr(Schema.Struct({ known: Count, complete: Schema.Boolean })),
  cost: Schema.NullOr(SessionCost),
  prompts: Schema.Array(
    Schema.Struct({
      ordinal,
      at: common.at,
      fromAgent: Schema.Boolean,
      sender: Schema.optionalKey(PromptSender),
      replyOutcome: Schema.optionalKey(Schema.Literals(["failed", "interrupted"])),
      text: Schema.String,
    }),
  ),
  started: Schema.Array(
    Schema.Struct({
      session: SessionId,
      title,
      tool: HistoryToolName,
      started: Count,
      prompt: Schema.NullOr(ordinal),
    }),
  ),
  startingPrompt: Schema.NullOr(Schema.Struct({ ordinal, numbering })),
  saves: Schema.Array(SessionSave),
  subagents: Count,
  otherCopies: Count,
  earlierCopies: Schema.Array(
    Schema.Struct({
      session: SessionId,
      numbering,
      activeAt: common.at,
      prompts: Count,
      onlyHere: Schema.Array(Schema.Struct({ ordinal, text: Schema.NullOr(Schema.String) })),
    }),
  ),
  eventsWithSubagents: Count,
  activityVersion: Schema.String,
  counted: Schema.Boolean,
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
    failure: Schema.NullOr(ToolFailure),
  }),
  Schema.Struct({ ordinal, kind: Schema.Literals(["setup", "result"]) }),
  Schema.Struct({
    ordinal,
    kind: Schema.Literal("compaction"),
    at: common.at,
    ...Compaction.fields,
    hasSummary: Schema.Boolean,
  }),
]);
export type ConversationEntry = typeof ConversationEntry.Type;

export const ConversationPage = Schema.Struct({
  entries: Schema.Array(ConversationEntry),
  next: Schema.NullOr(ordinal),
});

export const LineNumber = Count.check(Schema.isGreaterThanOrEqualTo(1));

export const EventBody = Schema.Struct({
  kind: Schema.String,
  body: Schema.String,
  length: Count,
  executorCalls: Schema.optionalKey(Schema.NonEmptyArray(ExecutorCallId)),
  editedLine: Schema.optionalKey(LineNumber),
});
export type EventBody = typeof EventBody.Type;

export const PromptTotals = Schema.Array(
  Schema.Struct({
    ordinal,
    startedAt: common.at,
    duration: Schema.NullOr(Count),
    ownDuration: Schema.NullOr(Count),
    cost: Schema.NullOr(SessionCost),
  }),
);
export type PromptTotals = typeof PromptTotals.Type;

export const StartedTotals = Schema.Array(
  Schema.Struct({
    session: SessionId,
    kind: StartedBy.fields.kind,
    title,
    tool: HistoryToolName,
    machine: Schema.String,
    startedBy: Schema.NullOr(SessionId),
    startedAt: common.at,
    activeAt: common.at,
    working: Schema.NullOr(Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String }))),
    cost: Schema.NullOr(SessionCost),
  }),
);
export type StartedTotals = typeof StartedTotals.Type;

const spent = {
  tokens: Schema.NullOr(TokenCounts),
  cost: Schema.NullOr(Amount),
  complete: Schema.Boolean,
};

export const SessionTimeline = Schema.Struct({
  numbering,
  total: Schema.Struct({ prompts: Count, ...spent }),
  prompts: Schema.Array(
    Schema.Struct({
      ordinal,
      text: Schema.optionalKey(Schema.NullOr(Schema.String)),
      startedAt: common.at,
      duration: Schema.NullOr(Count),
      ...spent,
      startedCount: Count,
      started: Schema.Array(
        Schema.Struct({
          session: SessionId,
          kind: StartedBy.fields.kind,
          startedAt: common.at,
          ...spent,
        }),
      ),
    }),
  ),
  after: Schema.NullOr(ordinal),
  latest: Schema.optionalKey(Schema.NullOr(SessionId)),
  earlierCopies: Schema.Array(SessionId),
});
export type SessionTimeline = typeof SessionTimeline.Type;

const span = {
  start: Schema.NullOr(Count),
  end: Schema.NullOr(Count),
};

export const ReplyStep = Schema.Struct({
  ...span,
  kind: Schema.Literal("reply"),
  ordinal,
  texts: Schema.Array(ordinal),
  excerpt: Schema.NullOr(Schema.String),
  model: common.model,
  tokens: Schema.NullOr(Schema.Struct({ input: Count, cached: Count, output: Count })),
  cost: Schema.NullOr(Schema.Union([SessionCost, Schema.Literal("elsewhere")])),
});
export type ReplyStep = typeof ReplyStep.Type;

export const ToolStep = Schema.Struct({
  ...span,
  kind: Schema.Literal("tool"),
  ordinal,
  result: Schema.NullOr(ordinal),
  name: identifier,
  summary: Schema.String,
  failure: Schema.NullOr(ToolFailure),
});
export type ToolStep = typeof ToolStep.Type;

export const CompactionStep = Schema.Struct({
  ...span,
  kind: Schema.Literal("compaction"),
  ordinal,
  ...Compaction.fields,
  hasSummary: Schema.Boolean,
});
export type CompactionStep = typeof CompactionStep.Type;

export const TimelineRun = Schema.Struct({
  ...span,
  session: SessionId,
  ordinal,
  parent: Schema.NullOr(Count),
  title,
  cost: Schema.NullOr(SessionCost),
  ownCost: Schema.optionalKey(Schema.NullOr(SessionCost)),
  steps: Schema.Array(Schema.Union([ReplyStep, ToolStep, CompactionStep])),
});
export type TimelineRun = typeof TimelineRun.Type;

const sampledUsage = Schema.NullOr(
  Schema.Struct({
    average: Share,
    peak: Share,
    readings: Count,
  }),
);

export const PromptMachineUsage = Schema.Struct({
  machineId: MachineId,
  cpu: sampledUsage,
  memory: sampledUsage,
  gpu: sampledUsage,
  samples: Schema.NonEmptyArray(
    Schema.Struct({
      offsetMs: Count,
      cpu: Schema.NullOr(Share),
      memory: Schema.NullOr(Share),
      gpu: Schema.NullOr(Share),
    }),
  ),
});
export type PromptMachineUsage = typeof PromptMachineUsage.Type;

export const PromptSteps = Schema.Struct({
  numbering,
  machineUsage: Schema.optionalKey(PromptMachineUsage),
  startedAt: common.at,
  runs: Schema.NonEmptyArray(TimelineRun),
});
export type PromptSteps = typeof PromptSteps.Type;
