import { assert, describe, test } from "ubqtest";

import { shellProgram } from "./shellProgram.ts";

const bash = (command: string) => shellProgram("Bash", JSON.stringify({ command }));

describe("a shell command counts under the program it runs", () => {
  const commands = [
    ["git status --short", "git"],
    ["cd /home/me/farm && pnpm test", "pnpm"],
    ["cd '/home/my farm'; NODE_ENV=test TOKEN=$(cat a | head) pnpm test 2>&1 | tail -5", "pnpm"],
    ["sudo -E timeout 30s /usr/bin/docker ps", "docker"],
    ["git add . && \\\n  git commit -m 'fix; rm -rf the pond && more'", "git"],
    ["git commit -m \"$(cat <<'EOF'\nfeat: npm run (all)\nEOF\n)\"", "git"],
    ["cat <<EOF > notes.md\nnpm install\ncargo build\nEOF\ncat notes.md", "cat"],
    ["for f in *.ts; do rg valve $f; done", "rg"],
    ["if [ -f a ]; then pnpm build; fi # git push", "pnpm"],
    ["pnpm build; echo done", "pnpm"],
    ["echo done", "echo"],
    ["bash -lc 'cd pond && cargo build'", "cargo"],
    ["(cd pond && make) &", "make"],
    ["pnpm test &> log.txt", "pnpm"],
  ] as const;

  for (const [index, [command, program]] of commands.entries()) {
    test(`command ${index} runs ${program}`, () => {
      assert.equal(bash(command), program);
    });
  }
});

test("a command that runs different programs counts as several", () => {
  assert.equal(bash("pnpm build && git push"), "several");
  assert.equal(bash("ls\ncargo test"), "several");
});

test("a pipe counts every program in it, except those that only trim what's printed", () => {
  assert.equal(bash("git log | rg valve"), "several");
  assert.equal(bash("git log |\n  rg valve"), "several");
  assert.equal(bash("pnpm test |\n  tail -5"), "pnpm");
  assert.equal(bash("pnpm test |& sort | uniq -c | /usr/bin/head"), "pnpm");
});

test("a name that isn't a well-known program counts as other, so it's never stored", () => {
  for (const command of [
    "SECRET=hunter2 ./deploy.sh --user carol",
    "/home/carol/bin/acme-payroll",
    "$RUNNER test",
    '"unclosed',
    "",
    "A=1",
  ]) {
    assert.equal(bash(command), "other");
  }

  assert.equal(shellProgram("Bash", "not json"), "other");
});

test("each agent's way of writing a command is read", () => {
  const cases = [
    ["exec_command", { cmd: "rg valve", workdir: "/pond" }],
    ["shell", { command: ["bash", "-lc", "cd pond && rg valve"] }],
    ["shell", { command: ["rg", "valve pump"] }],
  ] as const;

  for (const [tool, input] of cases) {
    assert.equal(shellProgram(tool, JSON.stringify(input)), "rg");
  }

  assert.equal(
    shellProgram("exec", 'await tools.exec_command({ cmd: "rg \\"valve\\" src", yield: 1 });'),
    "rg",
  );
  assert.equal(
    shellProgram(
      "exec",
      "tools.exec_command({workdir:'/pond',cmd:`rg a`});tools.exec_command({cmd:'git log'})",
    ),
    "several",
  );
  assert.equal(
    shellProgram("exec", 'tools.exec_command({cmd:"rg a"});tools.mcp__pond__pump({command:"on"})'),
    "rg",
  );
  assert.equal(
    shellProgram(
      "exec",
      'const cmds = ["git log"]; cmds.map((cmd) => tools.exec_command({ cmd }))',
    ),
    "other",
  );
});

test("a call that runs no shell command has no program", () => {
  assert.equal(shellProgram("Read", JSON.stringify({ file_path: "git" })), null);
  assert.equal(shellProgram("exec", "await tools.update_plan({})"), null);

  const patch = '+  tools.exec_command({ cmd: "rg valve" })\n'.repeat(500);
  assert.equal(shellProgram("exec", `await tools.apply_patch(${JSON.stringify(patch)})`), null);
  assert.equal(
    shellProgram("exec", 'await tools.mcp__pond__pump({ command: "start", controller: "shell" })'),
    null,
  );
});

test("a long command that never closes what it opens is still read", () => {
  for (const part of ['"$(', "bash -c '", "((", "<<A "]) {
    assert.equal(bash(`git log ${part.repeat(1500)}`), "git");
  }

  assert.equal(shellProgram("exec", "exec_command({cmd: `".repeat(500)), "other");
});
