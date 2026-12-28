import { assert, test } from "ubqtest";

import { allowanceInGb, parseAllowance } from "./storageAllowance.ts";

test("a blank allowance is unlimited and a zero allowance is distinct", () => {
  assert.equal(parseAllowance("  "), null);
  assert.equal(parseAllowance("0"), 0);
  assert.equal(parseAllowance(".5"), 500_000_000);

  for (const input of ["-1", "0.0000000001", "1e3", "NaN", "9,999", "9007199.254740992"]) {
    assert.equal(parseAllowance(input), undefined);
  }
});

test("editing a user preserves the exact number of bytes approved for an agent", () => {
  for (const bytes of [0, 1, 987_654_321, 2_500_000_000, Number.MAX_SAFE_INTEGER]) {
    assert.equal(parseAllowance(allowanceInGb(bytes)), bytes);
  }
});
