import { assert, test } from "ubqtest";

import { returnedText, setupSkills, skillReads } from "./skillReads.ts";

test("skill tools keep only a name, and acknowledgements never supply a size", () => {
  for (const [agent, tool, input, measured] of [
    ["claude-code", "Skill", { skill: "fruit:prune", args: "apple" }, false],
    ["zcode", "Skill", { skill: "fruit:prune" }, true],
    ["deepseek", "skill", { name: "fruit:prune" }, true],
    ["opencode", "skill", { name: "fruit:prune" }, true],
    ["opencode", "skill", { id: "fruit:prune" }, true],
  ] as const) {
    assert.deepEqual(skillReads(agent, tool, JSON.stringify(input)), [
      { skill: "fruit:prune", complete: measured, measured },
    ]);
  }

  assert.deepEqual(skillReads("opencode", "skill", '{"name":"../../orchard"}'), []);
  assert.deepEqual(skillReads("claude-code", "Skill", "not JSON"), []);
  assert.deepEqual(skillReads("kimi-code", "Skill", '{"skill":"prune"}'), []);
});

test("file reads separate a full read from an excerpt or a result that lacks the file", () => {
  const file = "/skills/prune/SKILL.md";

  for (const [agent, tool, input, complete, measured] of [
    ["pi", "read", { path: file }, true, true],
    ["pi", "read", { path: file, limit: 1 }, false, true],
    ["antigravity", "view_file", { AbsolutePath: file }, false, true],
    ["grok-build", "Read", { path: file }, false, false],
    ["claude-code", "Read", { file_path: file }, false, true],
    ["codex", "exec_command", { cmd: "sed -n '1,9p' " + file }, false, true],
    ["codex", "exec_command", { cmd: "cat ./SKILL.md", workdir: "/skills/prune/" }, true, true],
    [
      "codex",
      "exec_command",
      { cmd: "cat " + file + " /skills/prune/references/trees.md" },
      false,
      false,
    ],
  ] as const) {
    assert.deepEqual(skillReads(agent, tool, JSON.stringify(input)), [
      { skill: "prune", complete, measured },
    ]);
  }
});

test("scripted Codex reads use the nested command's output, excluding mentions and comments", () => {
  const call = 'await tools.exec_command({cmd:"cat /skills/prune/SKILL.md"})';

  const result =
    'Script completed\nWall time 0.1 seconds\nOutput:\n\n{"exit_code":0,"output":"Apple\\n"}';

  assert.deepEqual(skillReads("codex", "exec", call), [
    { skill: "prune", complete: true, measured: true },
  ]);
  assert.equal(returnedText("codex", "exec", result), "Apple\n");
  assert.equal(returnedText("codex", "exec", result + "\n{}"), null);
  assert.equal(returnedText("codex", "exec", "Script completed\nWall time 1s\nOutput:\nApp"), null);
  assert.equal(returnedText("codex", "exec", '{"exit_code":1,"output":"Failed"}'), null);
  assert.deepEqual(skillReads("codex", "exec", "// " + call), []);
  assert.deepEqual(skillReads("codex", "exec", JSON.stringify(call)), []);
  assert.deepEqual(
    skillReads("codex", "exec_command", '{"cmd":"cat > /skills/prune/SKILL.md"}'),
    [],
  );
  assert.deepEqual(
    skillReads("codex", "exec_command", '{"cmd":"rg apple /skills/prune/SKILL.md"}'),
    [],
  );
});

test("a successful shell command does not prove a redirected, filtered or conditional read succeeded", () => {
  for (const cmd of [
    "cat /skills/prune/SKILL.md | wc -c",
    "cat /skills/prune/SKILL.md >/dev/null",
    "cat /skills/prune/SKILL.md || cat /skills/plant/SKILL.md",
    "true || cat /skills/prune/SKILL.md",
    "cat /skills/prune/SKILL.md ; true",
  ]) {
    assert.deepEqual(skillReads("codex", "exec_command", JSON.stringify({ cmd })), []);
  }
});

test("an explicit activation omits the user's arguments and skill catalogue", () => {
  const expected = { skill: "prune", text: "Cut here." };

  assert.deepEqual(
    setupSkills(
      "pi",
      '<skill name="prune" location="/skills/prune/SKILL.md">\nCut here.\n</skill>\n\nA pear tree.',
    ),
    [expected],
  );
  assert.deepEqual(
    setupSkills(
      "kimi-code",
      'Skill tool loaded instructions for this request. Follow them.\n\n<skill-loaded name="prune" trigger="model-tool">\nCut here.\n</skill-loaded>',
    ),
    [expected],
  );
  assert.deepEqual(
    setupSkills("deepseek", '<skill_content name="prune">Cut here.</skill_content>'),
    [expected],
  );
  assert.deepEqual(setupSkills("codex", "<skills_instructions>prune</skills_instructions>"), []);
  assert.deepEqual(setupSkills("opencode", "Use the prune skill"), []);
});

test("only the command determines whether every shell read ran", () => {
  const file = "/skills/prune/SKILL.md";
  const input = (cmd: string) => JSON.stringify({ cmd, justification: "Read prune -> plant" });
  const reads = (cmd: string) => skillReads("codex", "exec_command", input(cmd));

  const shell = (cmd: string) =>
    skillReads("codex", "shell", JSON.stringify({ command: ["bash", "-lc", cmd] }));

  assert.deepEqual(reads("cat " + file), [{ skill: "prune", complete: true, measured: true }]);
  assert.deepEqual(reads("cat " + file + "\n"), reads("cat " + file));
  const pair = "cat " + file + " && cat /skills/plant/SKILL.md";
  assert.deepEqual(reads(pair), [
    { skill: "prune", complete: false, measured: false },
    { skill: "plant", complete: false, measured: false },
  ]);
  assert.deepEqual(reads("pwd && cat " + file), [
    { skill: "prune", complete: false, measured: false },
  ]);
  assert.deepEqual(shell(pair), reads(pair));

  for (const cmd of [
    "exec printf ready && cat " + file,
    "exit 0 && cat " + file,
    'if [ -f "' + file + '" ]; then cat "' + file + '"; fi',
    "if false\nthen cat " + file + "\nfi",
    "cat " + file + "\ntrue",
  ]) {
    assert.deepEqual(reads(cmd), []);
    assert.deepEqual(shell(cmd), []);
  }
});

test("only a direct scripted result can establish the full size", () => {
  const inner = 'await tools.exec_command({cmd:"cat ./SKILL.md",workdir:"/skills/prune"})';
  assert.deepEqual(skillReads("codex", "exec", "text(" + inner + ")"), [
    { skill: "prune", complete: true, measured: true },
  ]);

  const edited =
    'const r=await tools.exec_command({cmd:"cat /skills/prune/SKILL.md"}); text({...r,output:r.output.slice(0,3)})';

  assert.deepEqual(skillReads("codex", "exec", edited), []);
});

test("a quoted script example cannot change the skill name or mark an excerpt as complete", () => {
  const input = `await tools.exec_command({justification:'cmd: "cat /skills/sample/SKILL.md", workdir: "/skills/sample",', cmd: "head -n 3 ./SKILL.md", workdir: "/skills/prune"})`;
  assert.deepEqual(skillReads("codex", "exec", input), [
    { skill: "prune", complete: false, measured: true },
  ]);
});

test("a Kimi activation can itself contain an example activation", () => {
  const example = 'Example:\n<skill-loaded name="sample">\nText\n</skill-loaded>\nEnd.';
  const prefix = 'User activated the skill "prune". Follow the loaded skill instructions.\n\n';

  for (const body of [example, '<skill-loaded name="prune">\n' + example + "\n</skill-loaded>"]) {
    assert.deepEqual(setupSkills("kimi-code", prefix + body), [{ skill: "prune", text: example }]);
  }

  const sample = '<skill-loaded name="sample">\nText\n</skill-loaded>';
  const pair = sample + "\n" + sample.replace("sample", "other");
  assert.deepEqual(setupSkills("kimi-code", prefix + sample), [{ skill: "prune", text: sample }]);
  assert.deepEqual(setupSkills("kimi-code", prefix + pair), [{ skill: "prune", text: pair }]);
  assert.deepEqual(
    setupSkills("kimi-code", '<skill-loaded name="prune">\n' + pair + "\n</skill-loaded>"),
    [{ skill: "prune", text: pair }],
  );
  const inline = '<skill-loaded name="sample">Text</skill-loaded>';
  const bundled = '<skill-loaded name="prune">\n' + inline + "\n</skill-loaded>\n" + sample;
  assert.deepEqual(setupSkills("kimi-code", bundled), [
    { skill: "prune", text: inline },
    { skill: "sample", text: "Text" },
  ]);
});
