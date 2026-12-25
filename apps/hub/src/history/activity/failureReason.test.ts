import { assert, test } from "ubqtest";

import { failureReason } from "./failureReason.ts";

const call = {
  outcome: "failed",
  exitCode: 1,
  error: null,
  output: "",
  tool: "Bash",
  programs: [],
} as const;

const printed = [
  ["missing-command", "zsh: command not found: pnpn"],
  ["missing-command", "bash: line 1: pnpn: command not found"],
  ["missing-command", "/bin/sh: 1: pnpn: not found"],
  ["wrong-path", "cat: pond/valve.md: No such file or directory"],
  ["wrong-path", "File does not exist. Note: your current working directory is /pond."],
  ["wrong-path", "Error: ENOENT: no such file or directory, open 'pond.json'"],
  ["no-access", "touch: cannot touch '/pond': Permission denied"],
  ["no-access", "gh: Bad credentials (HTTP 401)"],
  ["network", "curl: (7) Failed to connect to localhost port 8080 after 0 ms"],
  ["wrong-arguments", "error: unknown option '--depht'"],
  [
    "wrong-arguments",
    "InputValidationError: Read failed: The required parameter `file_path` is missing",
  ],
  ["edit-mismatch", "<tool_use_error>String to replace not found in file.</tool_use_error>"],
  ["edit-mismatch", "File has not been read yet. Read it first before writing to it."],
  ["failed-tests", "Tests: 2 failed, 41 passed"],
  ["failed-tests", "test result: FAILED. 12 passed; 1 failed"],
  [
    "failed-check",
    "src/pond.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.",
  ],
  [
    "script-error",
    "Traceback (most recent call last):\n  File \"pond.py\", line 1\nKeyError: 'depth'",
  ],
  ["wrong-arguments", 'npm error Unknown command: "intsall"'],
  ["wrong-arguments", "ERR_PNPM_NO_SCRIPT  Missing script: test"],
  ["timed-out", "curl: (28) Operation timed out after 1001 milliseconds with 0 bytes received"],
  [
    "timed-out",
    "curl: (28) Failed to connect to localhost port 8080 after 1001 ms: Timeout was reached",
  ],
  [
    "wrong-path",
    "Traceback (most recent call last):\nFileNotFoundError: [Errno 2] No such file or directory: 'pond.json'",
  ],
  ["timed-out", "command timed out after 10000 milliseconds"],
  ["wrong-path", "error: pathspec 'pond' did not match any file(s) known to git"],
  [null, "error: failed to push some refs to 'example.test:pond.git'"],
  [null, "The pump stopped"],
  [null, "Tests: 0 failed, 41 passed\nThe pump stopped"],
] as const;

for (const [reason, output] of printed) {
  test(`${JSON.stringify(output)} is ${reason ?? "no known reason"}`, () => {
    assert.equal(failureReason({ ...call, output }), reason);
  });
}

test("a call that was refused, timed out or was cancelled keeps that reason whatever it printed", () => {
  const output = "zsh: command not found: pnpn";

  assert.equal(failureReason({ ...call, outcome: "denied", output }), "refused");
  assert.equal(failureReason({ ...call, outcome: "timed-out", output }), "timed-out");
  assert.equal(failureReason({ ...call, outcome: "cancelled", output }), "cancelled");
});

for (const [agent, output] of [
  ["Claude Code", "Exit code 1"],
  [
    "Codex",
    "Chunk ID: 1f\nWall time: 0.2 seconds\nProcess exited with code 1\nOriginal token count: 0\nOutput:\n",
  ],
  [
    "a Codex script",
    'Script completed\nWall time 1.2 seconds\nOutput:\n\n{"chunk_id":"a1","wall_time_seconds":0.5,"exit_code":1,"output":""}',
  ],
  ["DeepSeek", "[exit code: 1]"],
  ["Pi", "(no output)\n\nCommand exited with code 1"],
] as const) {
  test(`a search that ${agent} says printed nothing found nothing`, () => {
    assert.equal(failureReason({ ...call, programs: ["rg"], output }), "nothing-found");
  });
}

const codexScript = (...commands: readonly (readonly [exitCode: number, output: string])[]) =>
  [
    "Script completed\nWall time 1.2 seconds\nOutput:\n",
    ...commands.map(([exitCode, output]) =>
      JSON.stringify({ chunk_id: "a1", wall_time_seconds: 0.5, exit_code: exitCode, output }),
    ),
  ].join("\n");

for (const [reason, programs, exitCode, output] of [
  ["nothing-found", ["rg"], 1, codexScript([0, "src/pump.ts"], [1, ""])],
  [
    "wrong-path",
    ["rg", "cat"],
    1,
    codexScript([0, ""], [1, "cat: a: No such file or directory\n"]),
  ],
  [null, ["pnpm test", "rg"], 1, codexScript([0, "ok"], [1, ""])],
  [
    "failed-check",
    ["pnpm typecheck", "cat"],
    1,
    `${codexScript([2, "pond.ts(3,1): error TS2322: Type 'string' is wrong.\n".repeat(9)]).slice(0, 300)}\n${codexScript([1, "cat: a: No such file or directory\n"]).slice(-90)}`,
  ],
  ["nothing-found", ["pytest"], 5, codexScript([5, "== 1 warning ==\nno tests ran in 0.01s\n"])],
] as const) {
  test(`a Codex script that ran ${programs.join(" and ")} fails for its failed command's reason, ${reason ?? "unknown"}`, () => {
    assert.equal(failureReason({ ...call, programs, exitCode, output }), reason);
  });
}

test("a silent command is unexplained when it isn't a search or its search went wrong", () => {
  assert.equal(failureReason({ ...call, programs: ["git push"] }), null);
  assert.equal(failureReason({ ...call, programs: ["rg"], exitCode: 2 }), null);
});

test("a test runner that found no tests has no failed test", () => {
  const output = "===== no tests ran in 0.01s =====";

  assert.equal(
    failureReason({ ...call, programs: ["pytest"], exitCode: 5, output }),
    "nothing-found",
  );
});

test("a test runner or a checker that says nothing recognisable is named by what it runs", () => {
  assert.equal(failureReason({ ...call, programs: ["cd", "pnpm test"] }), "failed-tests");
  assert.equal(failureReason({ ...call, programs: ["cargo clippy"] }), "failed-check");
});
