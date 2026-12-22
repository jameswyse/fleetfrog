import { assert, test } from "ubqtest";

import { describeCost, money } from "./usageLabels.ts";

test("a minimum cost never rounds up past what's known", () => {
  const alone = { withSubagents: false };

  assert.equal(describeCost({ known: 3.556, complete: true }, alone), `About ${money(3.56)}`);
  assert.equal(describeCost({ known: 3.556, complete: false }, alone), `At least ${money(3.55)}`);
  assert.equal(describeCost({ known: 0.003, complete: false }, alone), `At least ${money(0)}`);
});
