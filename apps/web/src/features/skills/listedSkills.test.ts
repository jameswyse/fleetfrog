import { assert, test } from "ubqtest";

import {
  groupSkills,
  isRemoved,
  listSkills,
  mainFileIn,
  matchesSearch,
  passesFilter,
} from "./listedSkills.ts";
import { SkillFilter, type SkillSort } from "./skillFilters.ts";
import {
  at,
  draftOf,
  instructions,
  loadsOf,
  orchardSkills,
  setOf,
  skillFile,
  skillItem,
  versionOf,
} from "./testSkills.ts";

const agents = instructions("AGENTS.md", "Water in the morning.\n");
const claude = instructions("CLAUDE.md", "Water in the evening.\n");

const graft = skillItem("graft", undefined, orchardSkills);
const bud = skillItem("bud", undefined, { ...orchardSkills, repository: "example/arbour" });
const [mulch, prune, sow] = [skillItem("mulch"), skillItem("prune"), skillItem("sow")];

const set = setOf(
  [
    versionOf(2, [agents, bud, graft, mulch, prune], ["mulch"]),
    versionOf(1, [agents, graft, mulch]),
  ],
  [draftOf("CLAUDE.md", claude), draftOf("prune", null), draftOf("sow", sow)],
);

const listed = listSkills(
  set,
  [loadsOf("mulch", 4), loadsOf("graft", 9), loadsOf("sow", 1)],
  [
    { name: "graft", source: orchardSkills, checkedAt: at, failure: null, update: "d".repeat(40) },
    { name: "bud", source: orchardSkills, checkedAt: at, failure: null, update: null },
  ],
);

const named = (name: string) => {
  const found = listed.find((skill) => skill.name === name);
  assert(found, name);

  return found;
};

const order = (sort?: SkillSort) =>
  groupSkills(listed, sort).map(({ group, items }) => [group, items.map(({ name }) => name)]);

test("instructions, your skills and imported skills are separate groups, with the most loaded first", () => {
  assert.deepEqual(order(), [
    ["instructions", ["AGENTS.md", "CLAUDE.md"]],
    ["yours", ["mulch", "sow", "prune"]],
    ["imported", ["graft", "bud"]],
  ]);
  assert.deepEqual(
    groupSkills([named("graft")], undefined).map(({ group }) => group),
    ["imported"],
  );
});

test("sorting reorders skills inside their group and leaves the instructions by name", () => {
  assert.deepEqual(order("fewest"), [
    ["instructions", ["AGENTS.md", "CLAUDE.md"]],
    ["yours", ["prune", "sow", "mulch"]],
    ["imported", ["bud", "graft"]],
  ]);
  assert.deepEqual(order("name")[1], ["yours", ["mulch", "prune", "sow"]]);
  assert.deepEqual(order("source")[2], ["imported", ["bud", "graft"]]);
});

test("a skill removed in the draft is still listed, with its published files", () => {
  const removed = named("prune");

  assert(isRemoved(removed));
  assert.deepEqual(removed.item, prune);
  assert.deepEqual(removed.published, prune);
  assert(!isRemoved(named("mulch")));
});

test("a skill only in the draft has no published copy or version", () => {
  assert.match(named("sow"), { item: sow, published: null, lastVersion: null });
});

test("each skill names the latest version that changed it", () => {
  assert.equal(named("mulch").lastVersion?.number, 2);
  assert.equal(named("graft").lastVersion?.number, 1);
});

test("a skill nobody loaded counts zero, but without insights and for instructions the loads are unknown", () => {
  assert.equal(named("prune").loads, 0);
  assert.equal(named("AGENTS.md").loads, null);
  assert(listSkills(set, null).every(({ loads }) => loads === null));
});

test("the filters keep their own skills, and an unknown load isn't unused", () => {
  const passing = (filter?: SkillFilter) =>
    listed
      .filter((skill) => passesFilter(skill, filter))
      .map(({ name }) => name)
      .toSorted();

  assert.deepEqual(
    Object.fromEntries(SkillFilter.literals.map((filter) => [filter, passing(filter)])),
    {
      yours: ["mulch", "prune", "sow"],
      imported: ["bud", "graft"],
      updates: ["graft"],
      unused: ["bud", "prune"],
      draft: ["CLAUDE.md", "prune", "sow"],
    },
  );
  assert.equal(passing().length, listed.length);
});

test("a search matches every word in the name, description, source or file paths", () => {
  const scripted = {
    ...named("graft"),
    item: skillItem(
      "graft",
      [skillFile("SKILL.md", ""), skillFile("scripts/Cut.sh", "")],
      orchardSkills,
    ),
  };

  for (const search of ["", "  GRAFT ", "how orchard", "cut.sh", "graft scripts"]) {
    assert(matchesSearch(scripted, search), search);
  }

  assert(!matchesSearch(scripted, "graft prune"));
});

test("the main file is the skill's SKILL.md, or its first file without one", () => {
  const [first, entry] = [skillFile("a.md", "a"), skillFile("SKILL.md", "b")];

  assert.equal(mainFileIn(skillItem("mulch", [first, entry])).path, "SKILL.md");
  assert.equal(mainFileIn(skillItem("mulch", [first])).path, "a.md");
  assert.equal(mainFileIn(agents).path, "AGENTS.md");
});
