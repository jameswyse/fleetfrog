import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

export const agentNames = {
  "claude-code": "Claude Code",
  codex: "Codex",
  deepseek: "DeepSeek Harness",
} satisfies Record<HistoryTool, string>;
