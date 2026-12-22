import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

export const agentNames = { "claude-code": "Claude Code", codex: "Codex" } satisfies Record<
  HistoryTool,
  string
>;
