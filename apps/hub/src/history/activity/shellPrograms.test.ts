import { assert, describe, test } from "ubqtest";

import { mayMoveBranch, shellPrograms } from "./shellPrograms.ts";

const bash = (command: string) => shellPrograms("Bash", JSON.stringify({ command }));

describe("a shell command counts under each program it runs", () => {
  const commands = [
    ["git status --short", ["git status"]],
    ["cd /home/me/farm && pnpm test", ["pnpm test"]],
    [
      "cd '/home/my farm'; NODE_ENV=test TOKEN=$(cat a | head) pnpm test 2>&1 | tail -5",
      ["pnpm test"],
    ],
    ["sudo -E timeout 30s /usr/bin/docker ps", ["docker ps"]],
    ["git add . && \\\n  git commit -m 'fix; rm -rf the pond && more'", ["git add", "git commit"]],
    ["git commit -m \"$(cat <<'EOF'\nfeat: npm run (all)\nEOF\n)\"", ["git commit"]],
    ["cat 0<<EOF\nnpm install\nEOF", ["cat"]],
    ["cat <<EOF > notes.md\nnpm install\ncargo build\nEOF\ncat notes.md", ["cat"]],
    ["for f in *.ts; do rg valve $f; done", ["rg"]],
    ["if [ -f a ]; then pnpm build; fi # git push", ["pnpm build"]],
    ["pnpm build; echo done", ["pnpm build"]],
    ["echo done", ["echo"]],
    ["bash -lc 'cd pond && cargo build'", ["cargo build"]],
    ["(cd pond && make) &", ["make"]],
    ["pnpm test &> log.txt", ["pnpm test"]],
    ["pnpm build && git push", ["pnpm build", "git push"]],
    ["ls\ncargo test; ls", ["ls", "cargo test"]],
    ["git log | rg valve", ["git log", "rg"]],
    ["git log |\n  rg valve", ["git log", "rg"]],
    ["pnpm test |\n  tail -5", ["pnpm test"]],
    ["pnpm test |& sort | uniq -c | /usr/bin/head", ["pnpm test"]],
  ] as const;

  for (const [index, [command, programs]] of commands.entries()) {
    test(`command ${index} runs ${programs.join(" and ")}`, () => {
      assert.deepEqual(bash(command), programs);
    });
  }
});

test("a subcommand is found after the options in front of it", () => {
  assert.deepEqual(bash("git -C /pond -c core.pager=cat push origin main"), ["git push"]);
  assert.deepEqual(bash('pnpm --filter "@pond/pump" test'), ["pnpm test"]);
  assert.deepEqual(bash("gh pr merge 7"), ["gh pr"]);
  assert.deepEqual(bash("npm ci --ignore-scripts"), ["npm ci"]);
  assert.deepEqual(bash("git -C status push && pnpm --filter=test build"), [
    "git push",
    "pnpm build",
  ]);
  assert.deepEqual(bash("npm -w build test; pnpm -w --reporter dot build"), [
    "npm test",
    "pnpm build",
  ]);
  assert.deepEqual(bash("git help push; pnpm vitest run"), ["git", "pnpm"]);
});

test("a name that isn't well known counts as other or is left out, so it's never stored", () => {
  for (const command of [
    "SECRET=hunter2 ./deploy.sh --user carol",
    "/home/carol/bin/acme-payroll",
    "$RUNNER test",
    '"unclosed',
    "",
    "A=1",
  ]) {
    assert.deepEqual(bash(command), ["other"]);
  }

  assert.deepEqual(shellPrograms("Bash", "not json"), ["other"]);
  assert.deepEqual(bash("pnpm run deploy-acme"), ["pnpm run"]);
  assert.deepEqual(bash("git acme-payroll"), ["git"]);
});

test("each agent's way of writing a command is read", () => {
  const cases = [
    ["exec_command", { cmd: "rg valve", workdir: "/pond" }],
    ["shell", { command: ["bash", "-lc", "cd pond && rg valve"] }],
    ["shell", { command: ["rg", "valve pump"] }],
    ["run_command", { CommandLine: "rg valve", Cwd: "/pond" }],
  ] as const;

  for (const [tool, input] of cases) {
    assert.deepEqual(shellPrograms(tool, JSON.stringify(input)), ["rg"]);
  }

  assert.deepEqual(
    shellPrograms("exec", 'await tools.exec_command({ cmd: "rg \\"valve\\" src", yield: 1 });'),
    ["rg"],
  );
  assert.deepEqual(
    shellPrograms(
      "exec",
      "tools.exec_command({workdir:'/pond',cmd:`rg a`});tools.exec_command({cmd:'git log'})",
    ),
    ["rg", "git log"],
  );
  assert.deepEqual(
    shellPrograms("exec", 'tools.exec_command({cmd:"rg a"});tools.mcp__pond__pump({command:"on"})'),
    ["rg"],
  );
  assert.deepEqual(
    shellPrograms(
      "exec",
      'const cmds = ["git log"]; cmds.map((cmd) => tools.exec_command({ cmd }))',
    ),
    ["other"],
  );
});

test("a call that runs no shell command has no program", () => {
  assert.deepEqual(shellPrograms("Read", JSON.stringify({ file_path: "git" })), []);
  assert.deepEqual(shellPrograms("exec", "await tools.update_plan({})"), []);

  const patch = '+  tools.exec_command({ cmd: "rg valve" })\n'.repeat(500);
  assert.deepEqual(shellPrograms("exec", `await tools.apply_patch(${JSON.stringify(patch)})`), []);
  assert.deepEqual(
    shellPrograms("exec", 'await tools.mcp__pond__pump({ command: "start", controller: "shell" })'),
    [],
  );
});

test("a long command that never closes what it opens is still read", () => {
  for (const part of ['"$(', "bash -c '", "((", "<<A "]) {
    assert.deepEqual(bash(`git log ${part.repeat(1500)}`), ["git log"]);
  }

  assert.deepEqual(shellPrograms("exec", "exec_command({cmd: `".repeat(500)), ["other"]);
});

describe("a command that can put the session on another branch is told from one that can't", () => {
  const moves = [
    "git switch -c feat/gates",
    "cd /pond\ngit -C '/my pond' --no-pager checkout main",
    "bash -lc 'git checkout -b feat/gates'",
    "git worktree add ../gates",
    "git branch -m feat/gates",
    "gh -R acme/shop pr checkout 12",
    "gh pr -R acme/shop co 12",
    "gh pr merge 12 --squash --delete-branch",
    "gh pr merge -sd",
    "git checkout main 2>&1 | tail -3",
    "result=$(git switch main 2>&1)",
    "bash -lc 'result=$(git switch main 2>&1)'",
  ];

  const stays = [
    "git checkout -- pond.ts",
    "git checkout HEAD -- pond.ts",
    "git checkout --ours pond.ts",
    "git checkout .",
    "git checkout HEAD pond.ts",
    "git checkout pond.ts pump.ts",
    "git commit -m \"$(cat <<'EOF'\ngit switch main\nEOF\n)\"",
    "git checkout-index -a",
    "git switch --help",
    "git worktree list; git branch --show-current",
    "gh pr view 12",
    "gh pr list --search checkout",
    "gh pr merge 12 --squash",
    "rg 'git switch' docs",
    "git commit -m 'git switch main'",
    "cat <<EOF >notes.md\ngit switch main\nEOF",
  ];

  for (const command of moves) {
    test(`${JSON.stringify(command)} can move`, () => {
      assert(mayMoveBranch("Bash", JSON.stringify({ command })));
    });
  }

  for (const command of stays) {
    test(`${JSON.stringify(command)} stays`, () => {
      assert(!mayMoveBranch("Bash", JSON.stringify({ command })));
    });
  }

  test("a list of arguments and a script are read, and an unreadable command may have moved", () => {
    assert(mayMoveBranch("shell", JSON.stringify({ command: ["git", "checkout", "main"] })));
    assert(mayMoveBranch("exec", 'tools.exec_command({ cmd: "git switch main" })'));
    assert(!mayMoveBranch("exec", 'tools.exec_command({ cmd: "rg \\"git switch\\" docs" })'));
    assert(mayMoveBranch("exec", 'tools.exec_command({ cmd: "git switch " + branch })'));
    assert(mayMoveBranch("exec", "const cmd = 'git switch main'; tools.exec_command({ cmd })"));
  });
});
