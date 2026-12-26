import { assert, test } from "ubqtest";

import { confirmedScriptReads, scriptCandidates } from "./codexSkills.ts";
import { returnedText } from "./skillReads.ts";

const prune = "---\nname: prune\n---\nCut.\n";
const plant = "---\nname: 'plant'\n---\nSow.\n";

const single = 'await eval(load("run"))("cat /skills/prune/SKILL.md",9000)';

function loads(script: string, result: string) {
  const body = "Script completed\nWall time: 0.1 seconds\nOutput:\n\n" + result;

  return confirmedScriptReads(scriptCandidates(script), returnedText("codex", "exec", body) ?? "");
}

test("Codex scripts need both a read and the matching frontmatter", () => {
  for (const script of [
    single,
    single.replace("cat ", "/usr/bin/cat "),
    'store("sh",`async(cmd,max_output_tokens=4000)=>text((await tools.exec_command({cmd,max_output_tokens})).output)`);await eval(load("sh"))("cat /skills/prune/SKILL.md")',
    'text((await tools.exec_command({cmd:"cat /skills/prune/SKILL.md",max_output_tokens:9000})).output)',
    'const r=await tools.exec_command({cmd:"cat /skills/prune/SKILL.md"});text(r.output);',
  ]) {
    assert.deepEqual(loads(script, prune), [{ skill: "prune", text: prune, complete: true }]);
    assert.deepEqual(loads(script, "Cut."), []);
    assert.deepEqual(loads(script, plant), []);
    assert.deepEqual(loads(script, "Example:\n```yaml\n" + prune + "```"), []);
  }

  for (const cmd of ["rg name", "sed -i s/x/y/", "echo", "git diff", "wc -l", "cat >"]) {
    assert.deepEqual(loads(single.replace("cat ", cmd + " "), prune), []);
  }
});

test("quoted and folded names still have to match an input path", () => {
  for (const value of ['"prune"', "'prune'", ">-\n  prune", "|-\n  prune", "prune # note"]) {
    const text = prune.replace("prune", value);
    assert.deepEqual(loads(single, text), [{ skill: "prune", text, complete: true }]);
  }
});

test("multiple frontmatter blocks split output only when each file is identifiable", () => {
  const script =
    'const results=await Promise.all([tools.exec_command({cmd:"cat /skills/prune/SKILL.md"}),tools.exec_command({cmd:"cat /skills/plant/SKILL.md"})]);for(const result of results)text(result.output);';

  assert.deepEqual(loads(script, plant + "\n" + prune), [
    { skill: "plant", text: plant, complete: true },
    { skill: "prune", text: prune, complete: true },
  ]);

  const files =
    'const files=["/skills/prune/SKILL.md","/skills/plant/SKILL.md"];const r=await Promise.all(files.map(f=>tools.exec_command({cmd:`cat ${f}`})));for(const result of r)text(result.output)';

  const chained = single.replace("SKILL.md", "SKILL.md; cat /skills/plant/SKILL.md");

  const expected = [
    { skill: "prune", text: prune, complete: true },
    { skill: "plant", text: plant, complete: true },
  ];

  assert.deepEqual(loads(files, prune + "\n" + plant), expected);

  const inline =
    'for(const r of await Promise.all(["/skills/prune/SKILL.md","/skills/plant/SKILL.md"].map(f=>tools.exec_command({cmd:`cat ${f}`}))))text(r.output)';

  assert.deepEqual(loads(inline, prune + "\n" + plant), expected);
  assert.deepEqual(loads(chained, prune + plant), expected);
  assert.deepEqual(
    loads(chained.replaceAll("cat ", "sed -n '1,220p' "), prune + plant),
    expected.map((file) => ({ ...file, complete: false })),
  );
  assert.deepEqual(
    loads(files.replace("plant/SKILL.md", "plant/references/grow.md"), prune + "Extra"),
    [{ skill: "prune", text: null, complete: false }],
  );

  const results = [
    prune.trimEnd(),
    "Warning: truncated output (original token count: 9999)\n\n" + plant,
  ]
    .map((output) => JSON.stringify({ output, exit_code: 0 }))
    .join("\n");

  assert.deepEqual(loads(script.replace("result.output", "result"), results), [
    { skill: "prune", text: prune.trimEnd(), complete: true },
    { skill: "plant", text: plant, complete: false, shortened: true },
  ]);
  const mixed = single.replace("SKILL.md", "SKILL.md; cat /skills/plant/SKILL.md; wc -l README");
  assert.deepEqual(loads(mixed, prune + plant + "33 README"), [
    { skill: "prune", text: null, complete: false },
    { skill: "plant", text: null, complete: false },
  ]);
  const example = prune + "\n```md\n" + plant + "```\n";
  assert.deepEqual(loads(script, example), [{ skill: "prune", text: null, complete: false }]);
  const unrelated = script.replace("cat /skills/plant/SKILL.md", "ls");
  assert.deepEqual(loads(unrelated, prune + "example"), [
    { skill: "prune", text: null, complete: false },
  ]);
});

test("excerpts contribute only their own measured text", () => {
  const first = single.replace("cat ", "sed -n '1,220p' ");
  assert.deepEqual(loads(first, prune), [{ skill: "prune", text: prune, complete: false }]);
  assert.deepEqual(loads(first.replace("1,220p", "221,440p"), "Later lines"), []);
  const warning = "Warning: truncated output (original token count: 9000)\n\n";
  assert.deepEqual(loads(single, warning + prune), [
    { skill: "prune", text: prune, complete: false, shortened: true },
  ]);
});

test("only read operands can supply a name, even alongside another command", () => {
  const wc = single.replace(
    "cat /skills/prune/SKILL.md",
    "wc -l /skills/prune/SKILL.md; cat /skills/prune/references/template.md",
  );

  assert.deepEqual(loads(wc, "11 /skills/prune/SKILL.md\n" + prune), []);
  assert.deepEqual(loads(wc.replace("wc -l", "/usr/bin/wc -l"), prune), []);
  assert.deepEqual(loads('run("tee /skills/prune/SKILL.md <<EOF")', prune), []);
  const grep = single.replace("SKILL.md", "SKILL.md; grep -A3 name /skills/plant/SKILL.md");
  assert.deepEqual(loads(grep, prune + plant), [{ skill: "prune", text: null, complete: false }]);
  assert.deepEqual(loads(single, plant + "  ```yaml\n" + prune + "  ```\n"), []);
});

test("other helper output and reference files cannot contribute to a measured size", () => {
  const extra = single + ';await eval(load("run"))("wc -l README")';
  assert.deepEqual(loads(extra, prune + "33 README\n"), [
    { skill: "prune", text: null, complete: false },
  ]);
  const mixed = single.replace("cat ", "sed -n '1,220p' /skills/prune/references/trees.md ");
  assert.deepEqual(loads(mixed, prune + "Pear\n"), [
    { skill: "prune", text: null, complete: false },
  ]);
});

test("Codex reuses the shell reader's limit on command length", () => {
  assert.deepEqual(scriptCandidates(single.replace("cat ", "cat" + " ".repeat(65000))), []);
});

test("mapped commands only measure an unambiguous list of skill files", () => {
  const variable = single + ';const extra="wc -l README";await eval(load("run"))(extra)';
  assert.deepEqual(loads(variable, prune + "\n123 README\n"), [
    { skill: "prune", text: null, complete: false },
  ]);

  const commands =
    'const list=["cat /skills/prune/SKILL.md","wc -l README"];for(const cmd of list)text((await tools.exec_command({cmd})).output)';

  assert.deepEqual(loads(commands, prune + "\n123 README\n"), [
    { skill: "prune", text: null, complete: false },
  ]);

  const lists =
    'const sizes=["/skills/prune/SKILL.md"];const refs=["/skills/prune/references/template.md"];for(const f of sizes)await tools.exec_command({cmd:`wc -l ${f}`});for(const f of refs)text((await tools.exec_command({cmd:`cat ${f}`})).output)';

  assert.deepEqual(loads(lists, prune), []);
});

test("quoted search examples and ambiguous relative paths cannot supply a name", () => {
  const quoted = single.replace(
    "cat /skills/prune/SKILL.md",
    "rg -q 'example; cat /skills/prune/SKILL.md; example' README; cat references/template.md",
  );

  assert.deepEqual(loads(quoted, prune), []);
  assert.deepEqual(loads(single, plant + "<pre><code>\n" + prune + "</code></pre>"), []);

  const relative =
    'tools.exec_command({cmd:"cat ./SKILL.md",workdir:"/skills/prune"});tools.exec_command({cmd:"cat ./SKILL.md",workdir:"/skills/plant"})';

  assert.deepEqual(loads(relative, prune + "\n" + plant), []);
});

test("a line count in a truncation warning belongs to neither file", () => {
  const commands = single + ";" + single.replace("prune", "plant");

  const warning =
    "Warning: truncated output (original token count: 2107)\nTotal output lines: 1205\n\n";

  assert.deepEqual(loads(commands, prune + "\n" + warning + plant), [
    { skill: "prune", text: prune, complete: true },
    { skill: "plant", text: plant, complete: false, shortened: true },
  ]);
  assert.deepEqual(loads(commands, warning + prune + "\n" + plant), [
    { skill: "prune", text: prune, complete: false, shortened: true },
    { skill: "plant", text: plant, complete: true },
  ]);
});

test("scripts with ambiguous sources cannot establish names or full sizes", () => {
  const mapped =
    'const files=["/skills/prune/SKILL.md",...load("references")];const r=await Promise.all(files.map(f=>tools.exec_command({cmd:`cat ${f}`})))';

  assert.deepEqual(loads(mapped, prune + "Extra"), [
    { skill: "prune", text: null, complete: false },
  ]);
  assert.deepEqual(
    loads(
      mapped
        .replace('...load("references")', '"/references/template.md"')
        .replace("files.map", "files.filter(isReference).map"),
      prune,
    ),
    [],
  );

  const other =
    'tools.exec_command({cmd:"ls",workdir:"/skills/prune"});tools.exec_command({cmd:"cat SKILL.md"})';

  assert.deepEqual(loads(other, prune), []);

  const pair =
    'const a=await tools.exec_command({cmd:"cat /skills/prune/SKILL.md"});const b=await tools.exec_command({cmd:"cat /skills/plant/SKILL.md"});';

  assert.deepEqual(loads(pair + "text(a.output+b.output)", prune + plant), [
    { skill: "prune", text: null, complete: false },
    { skill: "plant", text: null, complete: false },
  ]);
  const example = prune.replace("prune", "other") + "<pre><code>\n" + prune + "</code></pre>\n";
  const later = pair.replace("cat /skills/plant", "sed -n '221,440p' /skills/plant");
  assert.deepEqual(loads(later + "text(a.output);text(b.output)", example + "\nLater"), []);

  const structured = [example, plant]
    .map((output) => JSON.stringify({ output, exit_code: 0 }))
    .join("\n");

  assert.equal(
    loads(pair + "text(a);text(b)", structured).some(({ skill }) => skill === "prune"),
    false,
  );
});

test("Codex counts confirmed paths even when shell operators prevent measurement", () => {
  for (const command of [
    "cat /skills/prune/SKILL.md; cat README; git log | head -5",
    "cat /skills/prune/SKILL.md | head -80",
    "cat /skills/prune/SKILL.md 2>/dev/null",
    "cat /skills/prune/SKILL.md </dev/null",
    "cat < /skills/prune/SKILL.md",
    "less /skills/prune/SKILL.md",
  ]) {
    const script = single.replace("cat /skills/prune/SKILL.md", command);
    assert.deepEqual(loads(script, prune), [{ skill: "prune", complete: false, text: null }]);
    assert.deepEqual(loads(script, plant), []);
  }

  const braces = single.replace("prune", "{prune,plant}");
  assert.deepEqual(loads(braces, prune + plant), [
    { skill: "prune", complete: true, text: prune },
    { skill: "plant", complete: true, text: plant },
  ]);
  assert.deepEqual(loads(braces, prune), [{ skill: "prune", complete: false, text: null }]);
  assert.deepEqual(loads(braces.replace("SKILL.md", "SKILL.md | head"), prune + plant), [
    { skill: "prune", complete: false, text: null },
    { skill: "plant", complete: false, text: null },
  ]);
});

test("only simple unquoted lists expand in read operands", () => {
  const read = (operand: string) => 'await run("cat ' + operand + '")';
  const before = prune.replace("prune", "tree-prune-now");
  const after = plant.replace("plant", "tree-plant-now");
  assert.deepEqual(loads(read("skills/tree-{prune,plant}-now/SKILL.md"), before + after), [
    { skill: "tree-prune-now", text: before, complete: true },
    { skill: "tree-plant-now", text: after, complete: true },
  ]);
  assert.deepEqual(loads('await run(`cat "$HOME"/skills/{prune,plant}/SKILL.md`)', prune + plant), [
    { skill: "prune", text: prune, complete: true },
    { skill: "plant", text: plant, complete: true },
  ]);

  for (const operand of [
    "'skills/{prune,plant}/SKILL.md'",
    'skills/"{prune,plant}"/SKILL.md',
    "skills/{prune..plant}/SKILL.md",
    "skills/{prune,{plant,cut}}/SKILL.md",
    "skills/${prune,plant}/SKILL.md",
    "skills/\\{prune,plant\\}/SKILL.md",
  ]) {
    assert.deepEqual(loads("await run(`cat " + operand + "`)", prune + plant), []);
  }

  assert.deepEqual(loads('store("files","skills/{prune,plant}/SKILL.md")', prune + plant), []);
});

test("Codex can confirm a path mentioned in a variable, a template or a stored command", () => {
  for (const source of [
    'const file="/skills/prune/SKILL.md";await run(`cat ${file}`)',
    'const cmd="cat /skills/prune/SKILL.md";await run(cmd)',
    'store("cmd","cat /skills/prune/SKILL.md");await run(load("cmd"))',
    "await run(`cat ${dir}/prune/SKILL.md`)",
    'const r=await tools.exec_command({cmd:"cat /skills/prune/SKILL.md"});text(r.output.slice(0,1000))',
    'const parts=(await read("/skills/prune/SKILL.md")).split("end");text(parts[0])',
  ]) {
    assert.deepEqual(
      loads(source, prune).map(({ skill }) => skill),
      ["prune"],
    );
    assert.deepEqual(loads(source, "---"), []);
  }
});

test("a second printed result with an unknown source cannot inflate a size", () => {
  assert.deepEqual(
    loads(
      single + ';await eval(load("run"))(load("referenceCommand"))',
      prune + "\nReference notes.",
    ),
    [{ skill: "prune", complete: false, text: null }],
  );
  const read = 'text((await tools.exec_command({cmd:"cat /skills/prune/SKILL.md"})).output);';

  for (const extra of [
    'text((await tools.exec_command({cmd:load("referenceCommand")})).output)',
    "text(reference)",
    "await tools.exec_command({cmd:reference})",
  ]) {
    assert.deepEqual(loads(read + extra, prune + "\nReference notes."), [
      { skill: "prune", complete: false, text: null },
    ]);
  }
});
