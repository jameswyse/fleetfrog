import type { HistoryTool } from "./history.ts";

export const agentNames = {
  "claude-code": "Claude",
  codex: "Codex",
  deepseek: "DeepSeek",
  "grok-build": "Grok",
  pi: "Pi",
  opencode: "OpenCode",
  "kimi-code": "Kimi Code",
  antigravity: "Antigravity",
  zcode: "ZCode",
} satisfies Record<HistoryTool, string>;
