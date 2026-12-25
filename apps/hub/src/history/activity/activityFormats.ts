import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

export const activityFormats = {
  codex: { copiedCallsKeep: "id", recordsCompactions: true },
  "claude-code": { copiedCallsKeep: "id and time", recordsCompactions: true },
  deepseek: { copiedCallsKeep: null, recordsCompactions: false },
  "grok-build": { copiedCallsKeep: null, recordsCompactions: false },
  pi: { copiedCallsKeep: "id and time", recordsCompactions: true },
  opencode: { copiedCallsKeep: "id and time", recordsCompactions: true },
  "kimi-code": { copiedCallsKeep: "id and time", recordsCompactions: true },
  antigravity: { copiedCallsKeep: "id and time", recordsCompactions: true },
  zcode: { copiedCallsKeep: "id and time", recordsCompactions: true },
} as const satisfies Record<
  HistoryTool,
  { copiedCallsKeep: "id" | "id and time" | null; recordsCompactions: boolean }
>;
