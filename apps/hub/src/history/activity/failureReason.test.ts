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
  ["timed-out", "command timed out after 10000 milliseconds"],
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

test("a search that printed nothing found nothing, and any other silent command is unexplained", () => {
  assert.equal(failureReason({ ...call, programs: ["rg"] }), "nothing-found");
  assert.equal(
    failureReason({ ...call, programs: ["rg"], output: "Exit code 1" }),
    "nothing-found",
  );
  assert.equal(failureReason({ ...call, programs: ["git push"] }), null);
  assert.equal(failureReason({ ...call, programs: ["rg"], exitCode: 2 }), null);
});

test("a test runner or a checker that says nothing recognisable is named by what it runs", () => {
  assert.equal(failureReason({ ...call, programs: ["cd", "pnpm test"] }), "failed-tests");
  assert.equal(failureReason({ ...call, programs: ["cargo clippy"] }), "failed-check");
});
