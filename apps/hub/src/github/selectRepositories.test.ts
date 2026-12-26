import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { selectRepositories } from "./selectRepositories.ts";

const now = DateTime.makeUnsafe("2026-12-01T12:00:00Z");

const quiet = Array.from({ length: 100 }, (_, index) => ({
  name: `pond-${index}`,
  pushedAt: null,
}));

test("each pass checks recent and active repositories and one quiet repository without repeats", () => {
  const recent = { name: "garden", pushedAt: now };
  const active = { name: "orchard", pushedAt: null };
  const first = selectRepositories([recent], [active, recent], [active, recent, ...quiet], 0, now);
  assert.deepEqual(first.selected, [active, recent, ...quiet.slice(0, 1)]);
  const next = selectRepositories([recent], [active], first.remaining, 1, now);
  assert.deepEqual(next.selected, [active, recent, ...quiet.slice(1, 2)]);
});

test("a busy owner stays bounded and every recent repository gets a turn", () => {
  const recent = quiet.map((repo) => ({ ...repo, pushedAt: now }));
  const selected = new Set<string>();

  for (let pass = 0; pass < 25; pass++) {
    const choice = selectRepositories(recent, [], recent, pass, now);
    assert.equal(choice.selected.length, 4);

    for (const repo of choice.selected) {
      selected.add(repo.name);
    }
  }

  assert.equal(selected.size, 100);
});
