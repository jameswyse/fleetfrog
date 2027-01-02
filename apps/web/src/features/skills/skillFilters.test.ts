import { Option } from "effect";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";

import { SkillFilter, SkillSort } from "./skillFilters.ts";

const searchAt = (address: string) => Option.getOrThrow(AppRoute.parse(address)).search;

test("every filter and sort survives in a link, and unknown ones are dropped", () => {
  for (const show of SkillFilter.literals) {
    assert.deepEqual<unknown>(searchAt(AppRoute.Skills.href({ search: { show } })), { show });
  }

  for (const sort of SkillSort.literals) {
    assert.deepEqual<unknown>(searchAt(AppRoute.Skills.href({ search: { sort } })), { sort });
  }

  assert.deepEqual<unknown>(searchAt("/skills?show=everything&sort=backwards&q=mulch"), {
    q: "mulch",
  });
});
