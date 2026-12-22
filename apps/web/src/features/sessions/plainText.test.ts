import { assert, test } from "ubqtest";

import { plainText } from "./plainText.ts";

test("a preview reads as plain text and keeps code, paths and arithmetic", () => {
  const previews = {
    "**Done.** `pump.ts` stops at the [high mark](https://example.test/mark).":
      "Done. pump.ts stops at the high mark.",
    "## Result Kept `src/**/*.ts` and **/fixtures, see [the no":
      "Result Kept src/**/*.ts and **/fixtures, see [the no",
    "Fixed (**twice**) in [notes](https://example.test/a-very-lo…": "Fixed (twice) in notes…",
    "Closes #12, costs 2 ** 3 and names snake_case":
      "Closes #12, costs 2 ** 3 and names snake_case",
    "Why does `cells[column]()` fail with `**options`?":
      "Why does cells[column]() fail with **options?",
    "> Use *staging* and _preview_": "Use staging and preview",
    "- Drain the pond - Feed the fish": "Drain the pond - Feed the fish",
    "1. Drain the pond 2. Feed the fish": "1. Drain the pond 2. Feed the fish",
    "Is Map<string, Frog> a <div>?": "Is Map<string, Frog> a <div>?",
  };

  assert.deepEqual(Object.keys(previews).map(plainText), Object.values(previews));
});
