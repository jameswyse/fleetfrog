import type { HistoryTool, NativeSessionId } from "@fleetfrog/protocol/domain/history";

type SessionKey = typeof NativeSessionId.Type;

const isHashed = (key: SessionKey) => key.charAt(14) === "8";
const same = (key: SessionKey) => key;
const unknown = () => null;

const ownSessionIds: Record<HistoryTool, (key: SessionKey) => string | null> = {
  codex: same,
  "claude-code": same,
  antigravity: same,
  "grok-build": (key) => `agent-${key}`,
  deepseek: (key) => (isHashed(key) ? null : key),
  "kimi-code": unknown,
  opencode: unknown,
  pi: unknown,
  zcode: unknown,
};

export function ownSessionId(agent: HistoryTool, key: SessionKey) {
  return ownSessionIds[agent](key);
}
