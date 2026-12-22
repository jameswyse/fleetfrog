import type { ToolStep } from "@fleetfrog/protocol/domain/history";

export const failureSample = 400;

const exitCodes = [
  /^Exit code:? (-?\d+)/,
  /^(?:[A-Z][A-Za-z ]+: .*\n)*Process exited with code (-?\d+)/,
  /^Script completed\n(?:Wall time .*\n)?Output:\n+\{"chunk_id":"[^"]*","wall_time_seconds":[\d.]+,"exit_code":(-?\d+)/,
];

const failedOpening =
  /^(?:Script failed|apply_patch verification failed|<tool_use_error>|error: )/i;

export function toolFailure(output: string): ToolStep["failure"] {
  for (const pattern of exitCodes) {
    const code = pattern.exec(output)?.[1];

    if (code !== undefined) {
      return Number(code) === 0 ? null : { exitCode: Number(code) };
    }
  }

  return failedOpening.test(output) ? { exitCode: null } : null;
}
