import { assert, describe, test } from "ubqtest";

import { decidePolicy } from "./agentPolicy.ts";

describe("decidePolicy", () => {
  test("keeps denials from files written before the denied list", () => {
    assert.deepEqual(decidePolicy({ allowedTiers: ["git"] }), {
      policy: { allowedTiers: ["git", "update", "t3code"] },
      defaulted: ["update", "t3code"],
      incomplete: true,
    });
  });

  test("follows a complete file", () => {
    assert.deepEqual(
      decidePolicy({ allowedTiers: ["git"], deniedTiers: ["cleanup", "update", "t3code"] }),
      {
        policy: { allowedTiers: ["git"] },
        defaulted: [],
        incomplete: false,
      },
    );
  });

  test("gives undecided tiers their defaults", () => {
    assert.deepEqual(decidePolicy({ allowedTiers: [], deniedTiers: ["git"] }), {
      policy: { allowedTiers: ["cleanup", "update", "t3code"] },
      defaulted: ["cleanup", "update", "t3code"],
      incomplete: true,
    });
    assert.deepEqual(decidePolicy(null).policy.allowedTiers, [
      "git",
      "cleanup",
      "update",
      "t3code",
    ]);
  });

  test("allows T3 Code updates on a machine whose policy predates them", () => {
    assert.deepEqual(decidePolicy({ allowedTiers: ["git"], deniedTiers: ["cleanup", "update"] }), {
      policy: { allowedTiers: ["git", "t3code"] },
      defaulted: ["t3code"],
      incomplete: true,
    });
  });
});
