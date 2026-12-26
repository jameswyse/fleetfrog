import { Schema } from "effect";

import { HistoryTool } from "./history.ts";
import { ReportedText } from "./reported.ts";

export const CodingAgentProgram = Schema.TaggedUnion({
  Installed: { tool: HistoryTool, version: Schema.NullOr(ReportedText) },
  NotInstalled: { tool: HistoryTool },
});
export type CodingAgentProgram = typeof CodingAgentProgram.Type;
