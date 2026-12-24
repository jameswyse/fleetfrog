import { createHash } from "node:crypto";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import type { HistoryTool, NativeSessionId, SubagentId } from "@fleetfrog/protocol/domain/history";

interface Recording {
  readonly session: typeof NativeSessionId.Type;
  readonly subagent: typeof SubagentId.Type | null;
}

export function hubSessionId(tool: HistoryTool, { session, subagent }: Recording) {
  if (tool === "codex" && subagent === null) {
    return SessionId.make(session);
  }

  const bytes = createHash("sha256")
    .update(`fleetfrog:${tool}:${session}${subagent === null ? "" : `:${subagent}`}`)
    .digest();

  bytes[6] = (bytes.readUInt8(6) & 0x0f) | 0x80;
  bytes[8] = (bytes.readUInt8(8) & 0x3f) | 0x80;

  const hex = bytes.toString("hex", 0, 16);

  return SessionId.make(
    [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join(
      "-",
    ),
  );
}
