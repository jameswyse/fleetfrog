import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

export const agentNames = {
  "claude-code": "Claude Code",
  codex: "Codex",
  deepseek: "DeepSeek",
  "grok-build": "Grok Build",
  pi: "Pi",
  opencode: "OpenCode",
} satisfies Record<HistoryTool, string>;
