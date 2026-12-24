import { assert, test } from "ubqtest";

import { toolFailure } from "./toolFailure.ts";

const header = "Chunk ID: 1f\nWall time: 0.2 seconds\n";
const script = "Script completed\nWall time 1.2 seconds\nOutput:\n\n";

for (const [name, output, failure] of [
  ["a Claude Code command's exit code", "Exit code 2\nno such pump", { exitCode: 2 }],
  ["a refused Claude Code tool", "<tool_use_error>File not read</tool_use_error>", {}],
  [
    "a Codex command's exit code",
    `${header}Process exited with code 127\nOutput:\n`,
    { exitCode: 127 },
  ],
  ["a Codex patch", "Exit code: 1\nWall time: 0 seconds\nOutput:\n", { exitCode: 1 }],
  ["a Codex script", "Script failed\nWall time 0.1 seconds\nOutput:\n", {}],
  [
    "a command inside a Codex script",
    `${script}{"chunk_id":"a1","wall_time_seconds":0.5,"exit_code":3,"output":""}`,
    { exitCode: 3 },
  ],
  ["a DeepSeek command's exit code", "no such pump\n[exit code: 4]", { exitCode: 4 }],
  ["a DeepSeek command's exit code before a blank line", "[exit code: 5]\n", { exitCode: 5 }],
  ["a DeepSeek command with long output", `${"drip\n".repeat(400)}[exit code: 1]`, { exitCode: 1 }],
] as const) {
  test(`${name} shows it failed`, () => {
    assert.deepEqual(toolFailure(output), { outcome: "failed", exitCode: null, ...failure });
  });
}

for (const [name, output] of [
  ["a command that exits with 0", `${header}Process exited with code 0\nOutput:\n`],
  [
    "a script whose command exits with 0",
    `${script}{"chunk_id":"a1","wall_time_seconds":0.5,"exit_code":0}`,
  ],
  [
    "a log that mentions a failure",
    `${header}Process exited with code 0\nOutput:\nProcess exited with code 1\n`,
  ],
  ["a file that mentions an exit code", "The pump stops with:\nExit code 1\nError: offline"],
  ["a Claude Code command that prints an error and exits with 0", "error: the pump is offline"],
  ["a file that mentions a DeepSeek exit code", "It prints:\n[exit code: 1]\nthen stops."],
  ["an empty result", ""],
] as const) {
  test(`${name} hasn't failed`, () => {
    assert.equal(toolFailure(output), null);
  });
}
