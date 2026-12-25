import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import type { SqlClient } from "effect/sql";

export const usageFormats = {
  codex: { format: "cumulative", scope: "prompt" },
  "claude-code": { format: "claude", scope: "prompt" },
  deepseek: { format: "response", scope: "prompt" },
  "grok-build": { format: "response", scope: "session" },
  pi: { format: "response", scope: "prompt" },
  opencode: { format: "response", scope: "prompt" },
  "kimi-code": { format: "response", scope: "prompt" },
  antigravity: { format: "response", scope: "prompt" },
  zcode: { format: "response", scope: "prompt" },
} as const satisfies Record<
  HistoryTool,
  { format: "cumulative" | "claude" | "response"; scope: "prompt" | "session" }
>;

const sessionUsageTools = HistoryTool.literals.filter(
  (tool) => usageFormats[tool].scope === "session",
);

export function belongsToPrompt(sql: SqlClient.SqlClient) {
  return sql`(e.kind<>'usage' or s.tool<>all(${sessionUsageTools}::text[])
    and e.details::json->'background' is null)`;
}

export function promptEvents(sql: SqlClient.SqlClient) {
  return sql`(history_events e join retained_history_sessions s on s.owner=e.owner and s.session=e.session
    and ${belongsToPrompt(sql)})`;
}
