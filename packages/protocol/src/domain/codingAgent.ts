import { Schema } from "effect";

import { HistoryToolName } from "./history.ts";
import { ReportedText } from "./reported.ts";

export const CodingAgentProgram = Schema.TaggedUnion({
  Installed: { tool: HistoryToolName, version: Schema.NullOr(ReportedText) },
  NotInstalled: { tool: HistoryToolName },
});
export type CodingAgentProgram = typeof CodingAgentProgram.Type;
