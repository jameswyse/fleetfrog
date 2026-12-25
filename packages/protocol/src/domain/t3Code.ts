import { Schema } from "effect";

import { Count } from "./count.ts";
import { HistoryTool } from "./history.ts";
import { ReportedText } from "./reported.ts";

export const T3ThreadAnswer = Schema.TaggedUnion({
  Read: { thread: ReportedText, title: ReportedText, link: Schema.NullOr(ReportedText) },
  Missing: { thread: ReportedText },
  Failed: { thread: ReportedText },
});
export type T3ThreadAnswer = typeof T3ThreadAnswer.Type;

export const ThreadSession = Schema.Struct({ tool: HistoryTool, session: Schema.String });
export type ThreadSession = typeof ThreadSession.Type;

export const T3CodeTurn = Schema.TaggedUnion({
  Read: { thread: Schema.String, sessions: Schema.Array(ThreadSession) },
  Wait: { seconds: Count },
});
export type T3CodeTurn = typeof T3CodeTurn.Type;
