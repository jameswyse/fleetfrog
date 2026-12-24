import type { SqlClient } from "effect/sql";

import type { ToolFailure } from "@fleetfrog/protocol/domain/history";

const failureOpening = 400;
const failureEnding = 40;

const exitCodes = [
  /^Exit code:? (-?\d+)/,
  /^(?:[A-Z][A-Za-z ]+: .*\n)*Process exited with code (-?\d+)/,
  /^Script completed\n(?:Wall time .*\n)?Output:\n+\{"chunk_id":"[^"]*","wall_time_seconds":[\d.]+,"exit_code":(-?\d+)/,
  /(?:^|\n)\[exit code: (-?\d+)\]\s*$/,
];

const failedOpening = /^(?:Script failed|apply_patch verification failed|<tool_use_error>)/;

export function failureSample(sql: SqlClient.SqlClient) {
  return sql`left(e.body,${failureOpening}::integer) || E'\\n' || right(e.body,${failureEnding}::integer)`;
}

export function toolFailure(output: string): ToolFailure | null {
  for (const pattern of exitCodes) {
    const code = pattern.exec(output)?.[1];

    if (code !== undefined) {
      return Number(code) === 0 ? null : { outcome: "failed", exitCode: Number(code) };
    }
  }

  return failedOpening.test(output) ? { outcome: "failed", exitCode: null } : null;
}
