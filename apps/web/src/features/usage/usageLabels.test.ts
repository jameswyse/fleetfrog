import { assert, test } from "ubqtest";

import { describeCost } from "./usageLabels.ts";

const digits = (text: string) => text.replaceAll(/\D/gu, "");

test("a minimum cost never rounds up past what's known", () => {
  const alone = { withSubagents: false };

  assert.equal(digits(describeCost({ known: 3.556, complete: true }, alone)), "356");
  assert.equal(digits(describeCost({ known: 3.556, complete: false }, alone)), "355");
});
